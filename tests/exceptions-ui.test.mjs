import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';
import { messages } from '../app/i18n.mjs';
import { createApi, ApiError } from '../app/api.mjs';
import { initialView, navHubs, visibleModules,
  CERT_CATEGORIES, CERT_STATUSES, certCategoryLabelKey, certStatusLabelKey,
  filterCertifications, certificationCounts } from '../app/domain.mjs';
import { expiringPanelState } from '../app/certifications-expiring-ui.mjs';
import { NAV_ITEMS, MOBILE_BAR, navLabel, renderMoreMenu } from '../app/navigation.mjs';
import { qualityNcrDetailMarkup } from '../app/quality-ui.mjs';
import { wirDetailMarkup } from '../app/quality-wir-ui.mjs';
import { itpDetailMarkup } from '../app/quality-itp-ui.mjs';
import {
  RULE_IDS, URGENCY_IDS, exceptionsMessageKeys,
  exceptionRuleKey, exceptionUrgencyKey, exceptionAgeLabel, exceptionOwnerLabel,
  shouldShowCalmExceptions, filterExceptionsData, orderExceptionRules,
  exceptionsCoverageMarkup, exceptionsCoverageState,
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
const slice = (start, end) => {
  const first = appSource.indexOf(start), last = appSource.indexOf(end, first);
  assert.ok(first >= 0 && last > first, `source section ${start}`);
  return appSource.slice(first, last);
};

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
const makeCoverage = (extra = {}) => ({
  rules: [
    { id: 'task_overdue', module: 'tasks', defaultUrgency: 'attention', source: 'tasks', ownerRoleKey: 'owner_or_editor', targetView: 'tasks' },
    { id: 'hse_certification_expired', module: 'hse', defaultUrgency: 'attention', source: 'employee_certifications', ownerRoleKey: 'owner_or_verifier', targetView: 'certifications' },
  ],
  notCovered: [
    { areaKey: 'deviations_overdue', reason: 'not_implemented', priority: 'medium' },
    { areaKey: 'materials_purchase_orders', reason: 'needs_model', priority: 'medium' },
    { areaKey: 'hse_actions_deadlines', reason: 'needs_owner_decision', priority: 'medium' },
  ],
  complete: false, ...extra,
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

test('exceptions sits in La Regia as the second entry, keeps the mobile bar at six slots and does not follow the quality grant (S4-I1)', () => {
  assert.equal(initialView({ width: 390, hash: '#exceptions' }), 'exceptions');
  assert.equal(initialView({ width: 1440, hash: '#exceptions' }), 'exceptions');
  assert.equal(NAV_ITEMS.includes('exceptions'), true);
  assert.equal(navLabel('exceptions'), 'exceptions');
  assert.deepEqual(navHubs({ quality: true }).find(hub => hub.id === 'regia').items,
    ['today', 'exceptions', 'overview', 'lookahead']);
  assert.deepEqual(navHubs().find(hub => hub.id === 'regia').items,
    ['today', 'exceptions', 'overview', 'lookahead']);
  // No alias and no module of its own: visible with quality off or absent;
  // the server gates each rule section instead.
  assert.deepEqual(visibleModules(['exceptions'], { quality: true }), ['exceptions']);
  assert.deepEqual(visibleModules(['exceptions'], { quality: false }), ['exceptions']);
  assert.deepEqual(visibleModules(['exceptions'], {}), ['exceptions']);
  assert.equal(MOBILE_BAR.includes('exceptions'), false);
  assert.equal(MOBILE_BAR.length, 5);
  const icon = key => `<i>${key}</i>`;
  const t = key => messages.it[key];
  const more = renderMoreMenu({ modules: { quality: true }, icon, t });
  assert.match(more, /data-hub="regia"[\s\S]*href="#exceptions"[\s\S]*href="#overview"[\s\S]*href="#lookahead"/);
  const denied = renderMoreMenu({ modules: {}, icon, t });
  assert.match(denied, /href="#exceptions"/);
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
    coverage: makeCoverage({ notCovered: [], complete: true }),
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

test('an allClear with uncovered areas says partial coverage and never all clear', () => {
  const okZero = (id, module) => makeRule({ id, module, status: 'ok', count: 0, items: [] });
  const base = makeData({
    allClear: true, partialData: false,
    summary: { total: 0, byUrgency: { critical: 0, high: 0, attention: 0 }, evaluatedRules: 2, unavailableRules: 0 },
    rules: [okZero('ncr_open_overdue', 'quality'), okZero('task_overdue', 'tasks')],
  });

  // No exception in the active rules, but three areas are not observed.
  const incomplete = { ...base, coverage: makeCoverage() };
  assert.deepEqual(exceptionsCoverageState(incomplete), { declared: true, complete: false, notCovered: 3 });
  assert.equal(shouldShowCalmExceptions(incomplete), false);
  for (const language of ['it', 'en']) {
    const html = exceptionsContentMarkup(incomplete, {}, ctx(language));
    assert.doesNotMatch(html, /class="calm-banner"/, language);
    assert.doesNotMatch(html, /exceptions[A-Z]/, `${language}: raw key leaked`);
    assert.match(html, /class="today-partial exceptions-coverage-partial"/);
    assert.match(html, /data-exceptions-coverage/);
    assert.match(html, /data-area="deviations_overdue"/);
    assert.match(html, /data-area="materials_purchase_orders"/);
    assert.match(html, /data-area="hse_actions_deadlines"/);
    assert.match(html, /data-rule="task_overdue"/);
    assert.match(html, /data-rule="hse_certification_expired"/);
  }
  const italian = exceptionsContentMarkup(incomplete, {}, ctx('it'));
  assert.match(italian, /Nessuna eccezione nelle regole attive · copertura parziale: 3 aree non coperte\./);
  assert.match(italian, /Copertura delle eccezioni/);
  assert.match(italian, /Aree non coperte \(3\)/);
  assert.match(italian, /Regole attive \(2\)/);
  assert.match(italian, /Deviazioni scadute o ferme/);
  assert.match(italian, /Regola non ancora implementata · Priorità media/);
  assert.match(italian, /Materiali e ordini in ritardo/);
  assert.match(italian, /Azioni e scadenze HSE/);
  assert.match(italian, /Attività scadute non chiuse[\s\S]*Esecuzione · Attività · Amministratore \/ Editor · Attività/);
  assert.match(italian, /Certificazioni scadute[\s\S]*HSE · Amministratore \/ Verificatore · Certificazioni/);
  const english = exceptionsContentMarkup(incomplete, {}, ctx('en'));
  assert.match(english, /No exception in the active rules · partial coverage: 3 areas not covered\./);
  assert.match(english, /Exception coverage/);
  assert.match(english, /Areas not covered \(3\)/);
  assert.match(english, /Overdue or stalled deviations/);

  // A filtered view keeps the declared coverage whole.
  const filtered = exceptionsContentMarkup(incomplete, { rule: 'task_overdue' }, ctx('it'));
  assert.match(filtered, /data-area="hse_actions_deadlines"/);
  assert.match(filtered, /data-rule="hse_certification_expired"/);

  // A server that declares nothing about its perimeter is not an all clear.
  assert.deepEqual(exceptionsCoverageState(base), { declared: false, complete: false, notCovered: 0 });
  assert.equal(shouldShowCalmExceptions(base), false);
  const undeclared = exceptionsContentMarkup(base, {}, ctx('it'));
  assert.doesNotMatch(undeclared, /class="calm-banner"/);
  assert.match(undeclared, /copertura delle eccezioni non dichiarata/);
  assert.doesNotMatch(undeclared, /data-exceptions-coverage/);

  // The absolute message stays with full coverage and no exception.
  const complete = { ...base, coverage: makeCoverage({ notCovered: [], complete: true }) };
  assert.deepEqual(exceptionsCoverageState(complete), { declared: true, complete: true, notCovered: 0 });
  assert.equal(shouldShowCalmExceptions(complete), true);
  const calm = exceptionsContentMarkup(complete, {}, ctx('it'));
  assert.match(calm, /class="calm-banner"/);
  assert.doesNotMatch(calm, /class="today-partial/);
  assert.match(calm, /Tutte le aree dichiarate sono coperte\./);

  // A payload that claims completeness while listing an uncovered area is not
  // complete: the list wins.
  const inconsistent = { ...base, coverage: makeCoverage({ complete: true }) };
  assert.equal(shouldShowCalmExceptions(inconsistent), false);
  assert.doesNotMatch(exceptionsContentMarkup(inconsistent, {}, ctx('it')), /class="calm-banner"/);

  // The two task rules and their age have their own labels in both languages.
  assert.equal(exceptionRuleKey('task_overdue'), 'exceptionsRule_task_overdue');
  assert.equal(exceptionRuleKey('verification_stalled'), 'exceptionsRule_verification_stalled');
  assert.equal(messages.it.exceptionsRule_task_overdue, 'Attività scadute non chiuse');
  assert.equal(messages.en.exceptionsRule_verification_stalled, 'Stalled verifications');
  const stalled = makeItem({ ruleId: 'verification_stalled', module: 'tasks', ageKind: 'since_to_verify', ageDays: 5 });
  assert.equal(exceptionAgeLabel(stalled, ctx('it')), 'In attesa di verifica da 5 gg');
  assert.equal(exceptionAgeLabel(stalled, ctx('en')), 'Awaiting verification for 5 days');

  // Unknown declared ids fall back to a label instead of leaking a key.
  const unknown = exceptionsCoverageMarkup({
    coverage: {
      rules: [{ id: 'future_rule', module: 'future', ownerRoleKey: 'future_role', targetView: 'future_view' }],
      notCovered: [{ areaKey: 'future_area', reason: 'future_reason', priority: 'future_priority' }],
      complete: false,
    },
  }, ctx('it'));
  assert.match(unknown, /Regola sconosciuta[\s\S]*Modulo · Amministratore non determinato · Vista non determinata/);
  assert.match(unknown, /Area non dichiarata[\s\S]*Motivo non disponibile · Priorità non disponibile/);
  assert.doesNotMatch(unknown, /exceptions[A-Z_]/);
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
  assert.match(html, /Elenco pendenze bloccanti aperte.*<strong class="num">0<\/strong>/);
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
  // S4-I1: a server-gated coverage limits the rule filter to readable rules.
  const gated = exceptionsToolbarMarkup(
    makeData({ coverage: makeCoverage() }), {}, ctx());
  assert.match(gated, /<option value="task_overdue">/);
  assert.doesNotMatch(gated, /<option value="ncr_open_overdue">/);
  // A present-but-empty coverage is an explicit server gate: no rule is
  // offered, instead of falling back to the full vocabulary.
  const explicitlyEmpty = exceptionsToolbarMarkup(
    makeData({ coverage: makeCoverage({ rules: [] }) }), {}, ctx());
  assert.doesNotMatch(explicitlyEmpty, /<option value="task_overdue">/);
  assert.doesNotMatch(explicitlyEmpty, /<option value="ncr_open_overdue">/);
  // Only an absent coverage falls back to the full vocabulary.
  const undeclaredToolbar = exceptionsToolbarMarkup(makeData({}), {}, ctx());
  assert.match(undeclaredToolbar, /<option value="task_overdue">/);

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

test('an urgency filter keeps a partial rule and its unavailable coverage with no matching item', () => {
  const partial = makeRule({
    id: 'attendance_missing_operational_day', module: 'workforce_presence', status: 'partial',
    unavailableReason: 'query_timeout', threshold: { kind: 'operational_day', graceMinutes: 0 },
    count: 1, items: [makeItem({
      id: 'att-1', ruleId: 'attendance_missing_operational_day', module: 'workforce_presence',
      urgency: 'critical', target: { view: 'workforce_presence', id: 'att-1' },
    })],
  });
  const data = makeData({
    allClear: false, partialData: true,
    summary: { total: 1, byUrgency: { critical: 1, high: 0, attention: 0 }, evaluatedRules: 0, unavailableRules: 1 },
    rules: [partial],
  });
  const filtered = filterExceptionsData(data, { urgency: 'high' });
  assert.deepEqual(filtered.rules.map(rule => rule.id), ['attendance_missing_operational_day']);
  assert.equal(filtered.rules[0].status, 'partial');
  assert.equal(filtered.rules[0].count, 0);
  assert.equal(filtered.summary.unavailableRules, 1);
  assert.equal(filtered.summary.total, 0);
  assert.equal(filtered.partialData, true);
  assert.equal(filtered.allClear, false);
  const html = exceptionsContentMarkup(data, { scopeAll: true, urgency: 'high' }, ctx());
  assert.match(html, /class="today-partial"/);
  assert.match(html, /data-status="partial"/);
  assert.match(html, /Nessuna eccezione rilevata sui dati disponibili · 1 regole non verificabili/);
});

test('the exceptions shell opens detail after route cleanup and keeps destination-site and source-site context', async () => {
  function exceptionsShell({
    siteId = 'site-a', view = 'exceptions', hash = '#exceptions',
    filters = { search: '', status: '', person: '', priority: '', kind: '' },
    session = {
      user: { id: 'synthetic' },
      roles: [{ site_id: 'site-a', role: 'editor' }, { site_id: 'site-b', role: 'editor' }],
      modules: {
        'site-a': { quality: true, documents: true, tasks: true, workforce_presence: true, registry: true, logistics: true, workforce_names: true, certifications: true },
        'site-b': { quality: true, documents: true, tasks: true, workforce_presence: true, registry: true, logistics: true, workforce_names: true, certifications: true },
      },
    },
    sites = [{ id: 'site-a' }, { id: 'site-b' }], tasks = [], language = 'it',
    certifications = [], employees = [],
  } = {}) {
    const events = [], detailCalls = [], renders = [], switches = [], notifications = [];
    let modalVersion = 0, modal = null, hashValue = hash;
    const showModal = (title, content) => { modalVersion += 1; modal = { title, content, version: modalVersion }; };
    const closeModal = () => { modalVersion += 1; modal = null; events.push('close-modal'); };
    const context = {
      siteId, view, filters: { ...filters }, taskView: 'board', language,
      state: { sites, memberAccess: {} }, session,
      originContext: null, reportPrintIntent: null,
      location: {
        get hash() { return hashValue; },
        set hash(value) { hashValue = value && !String(value).startsWith('#') ? `#${value}` : String(value); },
      },
      initialView, visibleModules,
      window: { innerWidth: 1344, scrollTo() {} },
      LOGIN_PANEL_HASH: '#login-panel', scrollToLoginPanel: () => false,
      $: () => ({ focus() {} }),
      t: key => messages[language][key] ?? key,
      toast: message => notifications.push(message),
      // Certifications list: the pieces renderCertifications reads from its surroundings.
      esc, coreFilters: { certifications: { employee: '', category: '', status: '' } },
      coreData: name => ({ certifications, employees }[name] ?? []),
      permissions: () => ({ certificationWrite: false }),
      expiringPanelState, filterCertifications, certificationCounts,
      CERT_CATEGORIES, CERT_STATUSES, certCategoryLabelKey, certStatusLabelKey,
      employeeLabel: employee => employee ? employee.name : '—',
      coreDate: value => value ?? '', coreValue: value => value ?? '',
      empty: title => `<p class="empty">${title}</p>`, button: () => '',
      showModal, closeModal,
      render: () => { renders.push(context.view); },
      siteTasks: () => tasks,
      selectSite: id => {
        switches.push(id);
        closeModal();
        context.originContext = null;
        run('exceptionsFilters = { scopeAll: false, rule: "", urgency: "" }');
        context.siteId = id;
        context.filters = { search: '', status: '', person: '', priority: '', kind: '' };
        context.render();
      },
    };
    const run = code => runInNewContext(code, context);
    const loader = targetView => async id => {
      detailCalls.push([targetView, id]);
      events.push(`detail:${targetView}:${id}:start`);
      showModal('loading', 'loading');
      const stamp = modalVersion;
      await Promise.resolve();
      if (stamp !== modalVersion) { events.push(`detail:${targetView}:${id}:discarded`); return; }
      showModal(`detail-${id}`, `detail:${id}`);
      events.push(`detail:${targetView}:${id}:opened`);
    };
    context.showQualityNcrDetail = loader('quality');
    context.showWirDetail = loader('wirs');
    context.showItpDetail = loader('itp');
    context.showPunchDetail = loader('punch');
    context.showCorrespondenceDetail = loader('correspondence');
    run([
      slice('const role = () =>', 'const permissions = () =>'),
      slice('const exceptionsCache = new Map();', 'function render() {'),
      slice('function filteredTasks()', 'function originBannerMarkup()'),
      slice('function handleRouteChange()', 'let loginRetryUntil'),
      slice('function go(next)', '// Menu navigation'),
      slice('function coreSelect(', 'const coreDetailButton'),
      slice('function certificationStatusBadge(', 'function showCertificationForm()'),
    ].join('\n'));
    return {
      context, run, events, detailCalls, renders, switches, notifications,
      modal: () => modal,
      route: () => run('handleRouteChange()'),
      renderCertificationsMarkup: () => run('renderCertifications()'),
      exceptionsFilters: () => JSON.parse(run('JSON.stringify(exceptionsFilters)')),
      setExceptionsFilters: value => run(`exceptionsFilters = ${JSON.stringify(value)}`),
      filteredTaskIds: () => JSON.parse(run('JSON.stringify(filteredTasks().map(task => task.id))')),
    };
  }

  for (const targetView of ['quality', 'wirs', 'itp', 'punch', 'correspondence']) {
    const ui = exceptionsShell();
    ui.context.openExceptionItem({ id: 'exception-1', siteId: 'site-a', target: { view: targetView, id: 'record-1' } });
    assert.equal(ui.context.location.hash, `#${targetView}`);
    assert.deepEqual(ui.detailCalls, [], `${targetView}: detail must wait for route handling`);
    ui.route();
    assert.deepEqual(ui.detailCalls, [[targetView, 'record-1']], targetView);
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(ui.modal()?.title, 'detail-record-1', `${targetView}: detail modal survives route cleanup`);
    assert.ok(ui.events.indexOf('close-modal') >= 0);
    assert.ok(ui.events.indexOf('close-modal') < ui.events.indexOf(`detail:${targetView}:record-1:start`), targetView);
    assert.equal(ui.events.includes(`detail:${targetView}:record-1:discarded`), false);
  }

  // Opening a task from exceptions uses the origin selection, not the shared
  // task filters; returning leaves the general task list unfiltered.
  const tasks = [{ id: 'task-1', title: 'keep One' }, { id: 'task-2', title: 'keep Two' }];
  const before = { search: 'keep', status: '', person: '', priority: '', kind: '' };
  const taskUi = exceptionsShell({ tasks, filters: before });
  taskUi.context.openExceptionItem({ id: 'exception-2', siteId: 'site-a', target: { view: 'tasks', id: 'task-2' } });
  assert.deepEqual(taskUi.context.filters, before);
  assert.equal(taskUi.context.location.hash, '#tasks');
  taskUi.route();
  assert.equal(taskUi.context.view, 'tasks');
  assert.deepEqual(taskUi.filteredTaskIds(), ['task-2']);
  taskUi.context.exceptionsReturnToOrigin();
  taskUi.route();
  assert.equal(taskUi.context.view, 'exceptions');
  assert.equal(taskUi.context.originContext, null);
  assert.deepEqual(taskUi.context.filters, before);
  assert.deepEqual(taskUi.filteredTaskIds(), ['task-1', 'task-2']);

  // All-sites exceptions evaluate module grants on the item's destination site
  // and return to the original source site with the all-sites filters restored.
  const crossSite = exceptionsShell();
  crossSite.context.session.modules['site-a'].tasks = false;
  crossSite.context.session.modules['site-a'].quality = true;
  crossSite.context.session.modules['site-b'].tasks = true;
  crossSite.setExceptionsFilters({ scopeAll: true, rule: 'commitments_missed_no_reason', urgency: 'high' });
  assert.equal(crossSite.run("moduleVisible('tasks', 'site-a')"), false);
  assert.equal(crossSite.run("moduleVisible('tasks', 'site-b')"), true);
  crossSite.context.openExceptionItem({ id: 'exception-3', siteId: 'site-b', target: { view: 'tasks', id: 'task-9' } });
  assert.deepEqual(crossSite.notifications, []);
  assert.deepEqual(crossSite.switches, ['site-b']);
  assert.equal(crossSite.context.siteId, 'site-b');
  assert.equal(crossSite.context.originContext.siteId, 'site-a');
  crossSite.route();
  crossSite.context.exceptionsReturnToOrigin();
  crossSite.route();
  assert.deepEqual(crossSite.switches, ['site-b', 'site-a']);
  assert.equal(crossSite.context.siteId, 'site-a');
  assert.equal(crossSite.context.view, 'exceptions');
  assert.deepEqual(crossSite.exceptionsFilters(),
    { scopeAll: true, rule: 'commitments_missed_no_reason', urgency: 'high' });

  // The reverse mismatch is rejected: the source site's grant never authorizes
  // a destination site that lacks the target module.
  const denied = exceptionsShell();
  denied.context.session.modules['site-b'].quality = false;
  assert.equal(denied.run("moduleVisible('quality', 'site-a')"), true);
  assert.equal(denied.run("moduleVisible('quality', 'site-b')"), false);
  denied.context.openExceptionItem({ id: 'exception-4', siteId: 'site-b', target: { view: 'quality', id: 'ncr-4' } });
  assert.deepEqual(denied.switches, []);
  assert.equal(denied.context.location.hash, '#exceptions');
  assert.equal(denied.notifications.length, 1);
  assert.equal(denied.notifications[0], messages.it.moduleUnavailable);

  // A certification exception target opens past the list filters: the row the
  // filters would hide is selected, and the filters themselves are left untouched.
  const certUi = exceptionsShell({
    certifications: [
      { id: 'cert-1', employee_id: 'emp-1', category: 'qualification', name: 'Visible valid', status: 'valid' },
      { id: 'cert-2', employee_id: 'emp-2', category: 'training', name: 'Expired target', status: 'expired' },
    ],
    employees: [{ id: 'emp-1', name: 'Ada' }, { id: 'emp-2', name: 'Bruno' }],
  });
  const certFilters = { employee: 'emp-1', category: 'qualification', status: 'valid' };
  certUi.context.coreFilters.certifications = { ...certFilters };
  const filtered = certUi.renderCertificationsMarkup();
  assert.match(filtered, /Visible valid/);
  assert.doesNotMatch(filtered, /Expired target/);
  certUi.context.openExceptionItem({ id: 'exception-5', siteId: 'site-a', target: { view: 'certifications', id: 'cert-2' } });
  certUi.route();
  assert.equal(certUi.context.view, 'certifications');
  assert.deepEqual(certUi.context.coreFilters.certifications, certFilters);
  const selected = certUi.renderCertificationsMarkup();
  assert.match(selected, /Expired target/);
  assert.doesNotMatch(selected, /Visible valid/);
  // Leaving the target view drops the selection: the filters answer again.
  certUi.context.location.hash = '#quality';
  certUi.route();
  const unselected = certUi.renderCertificationsMarkup();
  assert.match(unselected, /Visible valid/);
  assert.doesNotMatch(unselected, /Expired target/);
});

test('viewer without the documents grant opens quality, WIR and ITP details without listing documents', async () => {
  const uuid = {
    place: '11111111-1111-4111-8111-111111111111',
    asset: '22222222-2222-4222-8222-222222222222',
    revision: '33333333-3333-4333-8333-333333333333',
    member: '44444444-4444-4444-8444-444444444444',
  };
  const ncrRow = {
    id: 'ncr-1', siteId: 'site-1', number: 1, displayNumber: 'NCR-0001',
    title: 'Synthetic nonconformance', description: 'Synthetic description',
    severity: 'high', source: 'internal', status: 'issued',
    placeId: 'place-1', assetId: 'asset-1', documentRevisionId: uuid.revision,
    responsibleCompanyName: 'Synthetic company', version: 1,
    createdAt: '2026-02-01T08:00:00.000Z', updatedAt: '2026-02-01T08:00:00.000Z',
    responses: [], events: [], attachments: [],
  };
  const wirRow = {
    id: 'wir-1', siteId: 'site-1', number: 1, displayNumber: 'WIR-0001',
    title: 'Synthetic WIR', description: 'Synthetic description', status: 'requested',
    placeId: 'place-1', assetId: 'asset-1', documentRevisionId: uuid.revision,
    requestedById: 'user-editor', requestedAt: '2026-02-01T08:00:00.000Z',
    inspectorId: null, inspectedAt: null, qualityNcrId: null, supersedesWirId: null,
    itpPointId: null, itpPointCode: null, outcomeNote: null, version: 1,
    createdAt: '2026-02-01T08:00:00.000Z', updatedAt: '2026-02-01T08:00:00.000Z',
    events: [], attachments: [],
  };
  const itpRow = {
    id: 'itp-1', siteId: 'site-1', code: 'ITP-001', type: 'hold',
    title: 'Synthetic ITP point', acceptanceCriteria: 'Synthetic criterion',
    placeId: 'place-1', siteProgressItemId: 'progress-1', documentRevisionId: uuid.revision,
    status: 'planned', version: 1, createdBy: 'user-creator',
    createdAt: '2026-02-01T08:00:00.000Z', updatedAt: '2026-02-01T08:00:00.000Z',
    verifiedBy: null, verifiedAt: null, releasedBy: null, releasedAt: null,
    rejectedBy: null, rejectedAt: null, events: [], wirs: [],
  };
  let documentCalls = 0;
  const modals = [];
  const context = {
    session: { user: { id: 'synthetic' } }, siteId: 'site-1',
    state: { memberAccess: {} }, role: () => 'viewer',
    moduleVisible: name => name !== 'documents', documentsControl: () => false,
    t: key => messages.it[key] ?? key, esc, language: 'it',
    offline: false, navigator: { onLine: true },
    qualityReferenceCache: new Map(), qualityReferenceLoading: new Map(),
    qualityCache: new Map(),
    wirPlacesCache: new Map(), wirNcrCache: new Map(),
    wirReferenceCache: new Map(), wirReferenceLoading: new Map(), wirCache: new Map(),
    itpReferenceCache: new Map(), itpReferenceLoading: new Map(), itpCache: new Map(),
    QUALITY_NCR_LIST_LIMIT: 500, QUALITY_WIR_LIST_LIMIT: 500, QUALITY_ITP_LIST_LIMIT: 500,
    loadPages: async load => load({ limit: 500, offset: 0 }),
    qualityViewContext: extra => ({
      t: context.t, esc, language: 'it', role: 'viewer', userId: 'synthetic', offline: false, ...extra,
    }),
    wirViewContext: extra => ({
      t: context.t, esc, language: 'it', role: 'viewer', userId: 'synthetic', offline: false, ...extra,
    }),
    itpViewContext: extra => ({
      t: context.t, esc, language: 'it', role: 'viewer', userId: 'synthetic', offline: false, ...extra,
    }),
    correspondenceViewContext: () => ({ t: context.t, esc, language: 'it', role: 'viewer', offline: false }),
    qualityNcrDetailMarkup, wirDetailMarkup, itpDetailMarkup,
    correspondenceDetailMarkup: row => `<p>${esc(row.subject)}</p>`,
    modalVersion: 0,
    showModal(title, content, options = {}) {
      context.modalVersion += 1;
      modals.push({ title, content, options });
    },
    freshApi: {
      listPlaces: async () => [{ id: 'place-1', name: 'Synthetic place', code: 'PL-01' }],
      listAssets: async () => [{ id: 'asset-1', tag: 'TAG-01', name: 'Synthetic pump' }],
      listDocuments: async () => {
        documentCalls += 1;
        throw Object.assign(new Error('Forbidden'), { status: 403, code: 'FORBIDDEN' });
      },
      listAssignable: async () => [],
      listQualityNcrs: async () => [],
      listQualityWirs: async () => [],
      listQualityItpPoints: async () => [],
      listProgress: async () => [{ id: 'progress-1', description: 'Synthetic activity' }],
      getProgress: async id => ({ id, description: 'Synthetic activity' }),
      getQualityNcr: async () => ncrRow,
      getQualityWir: async () => wirRow,
      getQualityItpPoint: async () => itpRow,
    },
  };
  const run = code => runInNewContext(code, context);
  run([
    slice('async function loadReferenceMembers(selected) {', 'async function loadQuality(selected, filters) {'),
    slice('async function loadWirPlaces(selected, { force = false } = {}) {', 'async function loadWirs(selected, filters) {'),
    slice('async function loadItpReferences(selected, row = null, { force = false } = {}) {', 'async function loadItpPoints(selected, filters) {'),
    slice('async function openQualityDetail(row, notice = \'\') {', 'async function showQualityNcrDetail(id) {'),
    slice('async function showQualityNcrDetail(id) {', '// The bytes travel'),
    slice('async function openWirDetail(row, notice = \'\') {', 'async function showWirDetail(id) {'),
    slice('async function showWirDetail(id) {', '// The bytes travel'),
    slice('async function openItpDetail(row, notice = \'\', { error = false } = {}) {', 'async function showItpDetail(id) {'),
    slice('async function showItpDetail(id) {', 'async function submitItpForm(form) {'),
    slice('function openCorrespondenceDetail(row, notice = \'\') {', 'async function showCorrespondenceDetail(id) {'),
  ].join('\n'));
  const uuidPattern = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

  await run("showQualityNcrDetail('ncr-1')");
  await new Promise(resolve => setImmediate(resolve));
  let modal = modals.at(-1);
  assert.equal(modal.title, 'NCR-0001');
  assert.equal(modal.options.detail, true);
  assert.match(modal.content, /Synthetic place · PL-01/);
  assert.match(modal.content, /TAG-01 · Synthetic pump/);
  assert.match(modal.content, /Non disponibile/);
  assert.doesNotMatch(modal.content, uuidPattern);
  assert.doesNotMatch(modal.content, /403|Forbidden/);

  await run("showWirDetail('wir-1')");
  modal = modals.at(-1);
  assert.equal(modal.title, 'WIR-0001');
  assert.equal(modal.options.detail, true);
  assert.match(modal.content, /Synthetic place · PL-01/);
  assert.match(modal.content, /TAG-01 · Synthetic pump/);
  assert.match(modal.content, /Non disponibile/);
  assert.doesNotMatch(modal.content, uuidPattern);

  await run("showItpDetail('itp-1')");
  modal = modals.at(-1);
  assert.equal(modal.title, 'ITP-001');
  assert.equal(modal.options.detail, true);
  assert.match(modal.content, /Synthetic place · PL-01/);
  assert.match(modal.content, /Non disponibile/);
  assert.doesNotMatch(modal.content, uuidPattern);

  run("openCorrespondenceDetail({ id: 'corr-1', subject: 'Synthetic letter' })");
  modal = modals.at(-1);
  assert.equal(modal.title, 'Synthetic letter');
  assert.equal(modal.options.detail, true);
  assert.equal(documentCalls, 0);
});

test('age, owner and row metadata are localized in both languages without raw keys', () => {
  const item = makeItem({ ageKind: 'since_due', ageDays: 3, expectedOwner: { kind: 'role', key: 'owner_or_verifier' } });
  assert.equal(exceptionAgeLabel(item, ctx('it')), 'Scaduta da 3 gg');
  assert.equal(exceptionAgeLabel(item, ctx('en')), 'Overdue for 3 days');
  assert.equal(exceptionOwnerLabel(item.expectedOwner, ctx('it')), 'Amministratore / Verificatore');
  assert.equal(exceptionOwnerLabel(item.expectedOwner, ctx('en')), 'Site administrator / Verifier');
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
  assert.match(appSource, /source: 'exceptions', targetView, targetId: item\.target\.id,\s*returnTo: 'exceptions', siteId: originalSiteId, filters: \{ \.\.\.exceptionsFilters \}/);
  assert.match(appSource, /if \(!moduleVisible\(targetView, targetSiteId\)\) \{ toast\(t\('moduleUnavailable'\)\); return; \}/);
  for (const [target, detail] of [['quality', 'QualityNcr'], ['wirs', 'Wir'], ['itp', 'Itp'], ['punch', 'Punch'], ['correspondence', 'Correspondence']]) {
    assert.ok(appSource.includes(`if (pending.view === '${target}') void show${detail}Detail(pending.id);`), target);
  }
  const openItem = appSource.slice(appSource.indexOf('function openExceptionItem('),
    appSource.indexOf('function render() {'));
  assert.match(openItem, /pendingExceptionDetail = \{ view: targetView, id: item\.target\.id \};\s*go\(targetView\);/);
  assert.doesNotMatch(openItem, /void show\w+Detail\(item\.target\.id\)/);
  assert.match(appSource, /function handleRouteChange\(\)[\s\S]*closeModal\(\); render\(\);[\s\S]*openPendingExceptionDetail\(\)/);
  assert.match(appSource, /if \(targetView === 'workforce_presence'\) \{ go\('workforce_presence'\); return; \}/);
  assert.match(appSource, /if \(targetView === 'tasks'\) \{\s*taskView = 'list';\s*go\('tasks'\);/);
  assert.doesNotMatch(openItem, /filters = \{ \.\.\.filters, id: item\.target\.id \}/);
  assert.match(appSource, /const selected = origin \? all\.filter\(cert => cert\.id === origin\.targetId\) : \[\];/);
  assert.match(appSource, /const rows = selected\.length \? selected : filterCertifications\(all, filter\)/);
  assert.match(appSource, /if \(view === 'certifications'\) originContext = null;/);
  assert.match(appSource, /const keepExceptionsOrigin = typeof originContext === 'object' && originContext\?\.source === 'exceptions' && originContext\.targetView === view;/);
  assert.match(appSource, /exceptionsOriginBannerMarkup\(\)/);
  assert.match(appSource, /exceptionsOriginModalMarkup\(\)/);
  assert.match(appSource, /document\.addEventListener\('change', event => \{\s*if \(event\.target\.matches\('\[data-exceptions-scope\]'\)\) \{[\s\S]*exceptionsFilter/);
  // The online-only event handlers repaint the exceptions view too.
  assert.match(appSource, /window\.addEventListener\('offline', \(\) => \{[\s\S]*'exceptions'[\s\S]*\]\.includes\(view\)\) \{ closeModal\(\); render\(\); \}/);
  assert.match(appSource, /window\.addEventListener\('online', \(\) => \{[\s\S]*'exceptions'[\s\S]*\]\.includes\(view\)\) render\(\);/);
});

test('returning from an exception invalidates the aggregate cache and refetches even on the same site', async () => {
  const responses = [
    makeData({ marker: 'stale-open-ncr' }),
    makeData({ marker: 'fresh-all-clear', allClear: true, rules: [makeRule({ status: 'ok', count: 0, items: [] })] }),
  ];
  let calls = 0, renders = 0;
  const switches = [];
  const nodes = {
    '#main': { innerHTML: '', insertAdjacentHTML(_where, html) { this.innerHTML += html; }, removeAttribute() {}, setAttribute() {} },
    '#exceptions-view': { innerHTML: '' },
  };
  const context = {
    view: 'exceptions', siteId: 'site-a', session: { user: { id: 'synthetic' } },
    offline: false, navigator: { onLine: true }, language: 'it',
    state: { sites: [{ id: 'site-a' }] }, originContext: null,
    t: key => messages.it[key] ?? key, esc,
    heading: () => '', button: () => '', empty: () => '', errorMessage: error => String(error),
    moduleVisible: () => true, currentSite: () => ({ id: 'site-a', code: 'FITT-01', name: 'Borgo Nuvolario' }),
    timeZoneForSite: () => 'UTC',
    exceptionsContentMarkup: data => `<div data-marker="${data.marker}"></div>`,
    freshApi: { getExceptions: async () => { calls += 1; return responses[Math.min(calls - 1, responses.length - 1)]; } },
    $: selector => nodes[selector] || (nodes[selector] = {
      innerHTML: '', insertAdjacentHTML(_where, html) { this.innerHTML += html; }, removeAttribute() {}, setAttribute() {},
    }),
    closeModal: () => {},
    selectSite: id => { switches.push(id); context.siteId = id; },
    go: next => { context.view = next; context.__render(); },
    render: () => { renders += 1; context.__render(); },
  };
  const run = code => runInNewContext(code, context);
  run([
    slice('const exceptionsCache = new Map();', 'function render() {'),
    'this.__render = renderExceptions; this.__return = exceptionsReturnToOrigin;',
  ].join('\n'));
  context.__render();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls, 1);
  assert.match(nodes['#exceptions-view'].innerHTML, /stale-open-ncr/);
  const epochBefore = run('exceptionsEpoch');

  context.view = 'quality';
  context.originContext = {
    source: 'exceptions', targetView: 'quality', targetId: 'ncr-1', returnTo: 'exceptions',
    siteId: 'site-a', filters: { scopeAll: false, rule: 'ncr_open_overdue', urgency: '' },
  };
  run('exceptionsReturnToOrigin()');
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(switches, []);
  assert.equal(context.originContext, null);
  assert.equal(run('exceptionsEpoch'), epochBefore + 1);
  assert.equal(calls, 2);
  assert.equal(run('exceptionsCache.size'), 1);
  assert.match(nodes['#exceptions-view'].innerHTML, /fresh-all-clear/);
  assert.doesNotMatch(nodes['#exceptions-view'].innerHTML, /stale-open-ncr/);
});

test('a successful source register write invalidates the exceptions aggregate cache', async () => {
  const events = [];
  let qualityInvalidations = 0, detailOpened = null;
  class FakeFormData {
    constructor(form) { this.form = form; }
    *[Symbol.iterator]() { yield* (this.form._entries || []); }
  }
  const context = {
    view: 'quality', siteId: 'site-a', session: { user: { id: 'synthetic' } },
    offline: false, navigator: { onLine: true }, modalVersion: 2, role: () => 'owner',
    qualityCanVerify: () => true, qualityCanWrite: () => true,
    FormData: FakeFormData, t: key => key, errorMessage: error => String(error?.message ?? error),
    api: { recordQualityNcrEvent: async (id, payload) => { events.push({ id, payload }); return { id, status: 'closed', version: 3 }; } },
    freshApi: { getQualityNcr: async () => null },
    invalidateQuality: () => { qualityInvalidations += 1; },
    openQualityDetail: async row => { detailOpened = row; },
    closeModal: () => {}, render: () => {}, toast: () => {},
  };
  const run = code => runInNewContext(code, context);
  run([
    slice('const exceptionsCache = new Map();', 'function render() {'),
    slice('async function submitQualityForm(form) {', '// Work inspection requests (WIR).'),
  ].join('\n'));
  run(`exceptionsCache.set('synthetic:site-a::', { stale: true });
    exceptionsEpoch = 1;
    exceptionsLoading.set('pending', Promise.resolve());
    exceptionsErrors.set('error', new Error('stale'));
    exceptionsLastData = { stale: true };`);
  context.form = { dataset: { qualityForm: 'close', ncr: 'ncr-1', version: '2' }, _entries: [] };
  await run('submitQualityForm(form)');
  assert.deepEqual(JSON.parse(JSON.stringify(events)),
    [{ id: 'ncr-1', payload: { event: 'closed', version: 2, note: null } }]);
  assert.equal(qualityInvalidations, 1);
  assert.equal(detailOpened?.id, 'ncr-1');
  assert.equal(run('exceptionsEpoch'), 2);
  assert.equal(run('exceptionsCache.size'), 0);
  assert.equal(run('exceptionsLoading.size'), 0);
  assert.equal(run('exceptionsErrors.size'), 0);
  assert.equal(run('exceptionsLastData'), null);
});

test('source writes, tasks, work-day imports and return-to-origin invalidate the exceptions aggregate', () => {
  const blocks = {
    correspondence: slice('async function submitCorrespondenceForm(', '// Quality register (NCR).'),
    qualityNcr: slice('async function submitQualityForm(', '// Work inspection requests (WIR).'),
    wir: slice('async function submitWirForm(', '// Punch list register.'),
    punch: slice('async function submitPunchForm(', '// Inspection and test plan (ITP) register.'),
    itp: slice('async function submitItpForm(', 'function auditEntityType()'),
    weeklyCommitments: slice('async function submitWeeklyForm(', 'function renderLookahead()'),
  };
  for (const [name, block] of Object.entries(blocks)) {
    assert.match(block, /invalidateExceptionsCache\(\)/, name);
  }
  assert.match(slice('async function writeOperation(', 'const syncBadge ='), /invalidateExceptionsCache\(\)/);
  assert.match(slice('async function syncQueue(', 'async function writeOperation('), /invalidateExceptionsCache\(\)/);
  assert.match(slice('async function handleImport(', 'const deviationWrite ='), /invalidateExceptionsCache\(\)/);
  assert.match(slice('function exceptionsReturnToOrigin()', 'function openPendingExceptionDetail()'), /invalidateExceptionsCache\(\)/);
  assert.match(appSource, /function invalidateExceptionsCache\(\) \{\s*exceptionsEpoch \+= 1;\s*exceptionsCache\.clear\(\);\s*exceptionsLoading\.clear\(\);\s*exceptionsErrors\.clear\(\);\s*exceptionsLastData = null;/);
});

test('the service worker, browser allowlists and styles ship the exceptions module', () => {
  assert.match(swSource, /'\.\/exceptions-ui\.mjs'/);
  assert.match(swSource, /const VERSION = 'siteassistant-v15-160';/);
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
