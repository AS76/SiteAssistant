import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createContext, runInContext } from 'node:vm';
import {
  NAV_HUBS, navHubs, hubForView, initialView, corePermissions, roleVisibleViews,
} from '../app/domain.mjs';
import {
  NAV_ITEMS, MOBILE_BAR, navLabel, navHubIds, renderHubBar, renderSubStrip, renderMobileNav, renderMoreMenu,
} from '../app/navigation.mjs';
import { messages } from '../app/i18n.mjs';

const source = await readFile(new URL('../app/app.mjs', import.meta.url), 'utf8');
const css = await readFile(new URL('../app/styles.css', import.meta.url), 'utf8');
const shell = await readFile(new URL('../app/index.html', import.meta.url), 'utf8');
const worker = await readFile(new URL('../app/sw.js', import.meta.url), 'utf8');
const manifest = await readFile(new URL('../app/storage-manifest.mjs', import.meta.url), 'utf8');
const t = language => key => messages[language][key];
const icon = key => `<svg data-icon="${key}"></svg>`;

// ---------------------------------------------------------------------------
// The five hubs (D1/D6): domain model
// ---------------------------------------------------------------------------

test('the five hubs partition the shell views: no duplicates, no D4 views, no excluded capability (S5)', () => {
  assert.deepEqual(navHubIds(), ['regia', 'execution', 'assurance', 'logistics', 'governance']);
  const items = NAV_HUBS.flatMap(hub => hub.items);
  assert.equal(items.length, 27);
  assert.equal(new Set(items).size, 27);
  assert.ok(NAV_HUBS.every(hub => hub.items.length <= (hub.id === 'assurance' ? 7 : 6)));
  for (const outOfHub of ['sites', 'reporting', 'report']) assert.ok(!items.includes(outOfHub), outOfHub);
  // S5: the excluded hse view has no hub entry in any grant state.
  assert.ok(!items.includes('hse'), 'hse');
});

test('navHubs filters explicit denials, omits emptied hubs and never mutates its input', () => {
  assert.deepEqual(navHubs(), navHubs({}));
  const modules = { tasks: false, diary: false, progress: false, deviations: false, bookings: false, wbs: false };
  const before = structuredClone(modules);
  assert.deepEqual(navHubs(modules).map(hub => [hub.id, hub.items]), [
    ['regia', ['today', 'exceptions', 'overview']],
    ['assurance', ['handover', 'areas', 'certifications']],
    ['logistics', ['places', 'assets', 'tools']],
    ['governance', ['documents', 'client_messages', 'impacts']],
  ]);
  assert.deepEqual(modules, before);
  // Mutating a result never leaks into the frozen model.
  const result = navHubs(); result[0].items.push('synthetic');
  assert.deepEqual(navHubs()[0].items, ['today', 'exceptions', 'overview', 'lookahead']);
});

test('hubForView maps each hub view to its hub and nothing else', () => {
  for (const hub of NAV_HUBS) for (const item of hub.items) assert.equal(hubForView(item).id, hub.id);
  for (const outOfHub of ['sites', 'reporting', 'report', 'settings', 'unknown']) assert.equal(hubForView(outOfHub), null);
});

test('an empty hash lands on Today at every viewport width; only unknown hashes fall back to the overview', () => {
  for (const width of [320, 390, 639, 640, 768, 1179, 1180, 1280, 1440]) {
    assert.equal(initialView({ width }), 'today');
    assert.equal(initialView({ width, hash: '' }), 'today');
    assert.equal(initialView({ width, hash: '#nope' }), 'overview');
    assert.equal(initialView({ width, hash: '#tasks' }), 'tasks');
    assert.equal(initialView({ width, hash: '#today' }), 'today');
  }
});

// ---------------------------------------------------------------------------
// The pure renderers (D6): hub bar, sub-strip, bottom bar, «Altro»
// ---------------------------------------------------------------------------

test('the hub bar lists one anchor per hub in hub order and marks a single active hub', () => {
  const hubs = navHubs({});
  const html = renderHubBar({ hubs, activeId: 'execution', t: t('it') });
  const links = [...html.matchAll(/<a href="#([^"]+)" data-hub="([^"]+)"([^>]*)><span>([^<]+)<\/span><\/a>/g)];
  assert.deepEqual(links.map(match => [match[1], match[2]]), [
    ['today', 'regia'], ['tasks', 'execution'], ['handover', 'assurance'], ['places', 'logistics'], ['documents', 'governance'],
  ]);
  assert.match(html, /<a href="#tasks" data-hub="execution" aria-current="true"><span>Esecuzione<\/span><\/a>/);
  assert.equal((html.match(/aria-current="true"/g) || []).length, 1);
  assert.doesNotMatch(html, /aria-current="page"/);
  assert.doesNotMatch(renderHubBar({ hubs, activeId: 'reporting', t: t('it') }), /aria-current/);
});

test('the sub-strip lists the visible views of the active hub with compact labels and one current page', () => {
  const hub = navHubs({}).find(item => item.id === 'execution');
  const html = renderSubStrip({ hub, view: 'bookings', icon, t: t('it') });
  assert.deepEqual([...html.matchAll(/href="#([^"]+)"/g)].map(match => match[1]),
    ['tasks', 'diary', 'progress', 'deviations', 'bookings', 'wbs']);
  assert.equal((html.match(/aria-current="page"/g) || []).length, 1);
  assert.ok(html.includes(`<a href="#bookings" aria-current="page">${icon('bookings')}<span>${messages.it.bookingsShort}</span></a>`), 'current page in the sub-strip');
  assert.match(html, new RegExp(`<span>${messages.it.diaryNav}</span>`));
  assert.match(html, new RegExp(`<span>${messages.it.progressShort}</span>`));
  assert.match(html, new RegExp(`<span>${messages.it.deviationsShort}</span>`));
  // The full label is used only when the alias is unknown.
  assert.match(renderSubStrip({ hub: navHubs({}).find(item => item.id === 'regia'), view: 'overview', icon, t: t('it') }),
    new RegExp(`<span>${messages.it.overview}</span>`));
});

test('the mobile bar keeps six slots: five primaries and Altro, filtered by grants and compact-labeled', () => {
  const html = renderMobileNav({ modules: {}, view: 'today', icon, t: t('it') });
  assert.deepEqual([...html.matchAll(/href="#([^"]+)"/g)].map(match => match[1]), ['today', 'tasks', 'diary', 'deviations', 'progress']);
  assert.ok(html.includes(`href="#today" aria-current="page">${icon('today')}<span>${messages.it.today}</span>`), 'current page in the bar');
  assert.ok(html.endsWith(`<button type="button" class="nav-more" data-command="more-nav" aria-haspopup="dialog">${icon('more')}<span>Altro</span></button>`), 'Altro closes the bar');
  assert.equal((html.match(/aria-current="page"/g) || []).length, 1);
  // Denied primaries drop out of the bar; a view outside the visible bar activates Altro.
  const denied = renderMobileNav({ modules: { tasks: false, diary: false }, view: 'wbs', icon, t: t('it') });
  assert.deepEqual([...denied.matchAll(/href="#([^"]+)"/g)].map(match => match[1]), ['today', 'deviations', 'progress']);
  assert.match(denied, /class="nav-more active"/);
  // English compact labels on the same bar.
  const en = renderMobileNav({ modules: {}, view: 'progress', icon, t: t('en') });
  assert.ok(en.includes(`href="#progress" aria-current="page">${icon('progress')}<span>${messages.en.progressShort}</span>`), 'current page, English');
  assert.match(en, /<span>More<\/span><\/button>$/);
});

test('Altro puts sites first, keeps the high-frequency views on top, groups the rest by hub without duplicates', () => {
  const grants = { quality: true, documents: true, logistics: true, workforce_presence: true, registry: true };
  const html = renderMoreMenu({ modules: grants, icon, t: t('it') });
  assert.ok(html.includes(`<a href="#sites">${icon('sites')}<span>${messages.it.manageSites}</span></a><a href="#wirs">`), 'sites first, labeled manageSites');
  const all = [...html.matchAll(/href="#([^"]+)"/g)].map(match => match[1]);
  assert.deepEqual(all.slice(0, 3), ['sites', 'wirs', 'documents']);
  assert.equal(all.length, new Set(all).size, 'every view appears exactly once');
  assert.equal(all.includes('reporting'), false);
  assert.match(html, /<div class="more-section" data-hub="regia"><h3>Regia cantiere<\/h3><a href="#exceptions">/);
  assert.match(html, /<div class="more-section" data-hub="execution"><h3>Esecuzione<\/h3><a href="#bookings">/);
  // The bottom-bar views stay out of the sheet; the top block appears exactly once.
  for (const key of MOBILE_BAR) assert.equal(all.filter(item => item === key).length, 0, key);
  for (const key of ['sites', 'wirs', 'documents']) assert.equal(all.filter(item => item === key).length, 1, key);
});

test('Altro hides denied views, omits emptied hubs and keeps the top block in order', () => {
  const html = renderMoreMenu({ modules: {}, icon, t: t('it') });
  const all = [...html.matchAll(/href="#([^"]+)"/g)].map(match => match[1]);
  // Without grants `sites` and the documents consultation view (S4-I2) are
  // visible on top: wirs lives in the strict quality module and correspondence
  // in the strict documents module.
  assert.deepEqual(all.slice(0, 2), ['sites', 'documents']);
  for (const key of ['itp', 'wirs', 'quality', 'logistics', 'correspondence', 'workforce_presence', 'registry']) assert.ok(!all.includes(key), key);
  // No duplicates and no emptied sections.
  assert.equal(all.length, new Set(all).size);
  const sections = [...html.matchAll(/<div class="more-section" data-hub="([^"]+)">/g)].map(match => match[1]);
  assert.deepEqual(sections, ['regia', 'execution', 'assurance', 'logistics', 'governance']);
  // Denying the only remaining view of a hub removes the whole section.
  const denied = renderMoreMenu({ modules: { client_messages: false, impacts: false }, icon, t: t('it') });
  assert.doesNotMatch(denied, /data-hub="governance"/);
  assert.match(denied, /data-hub="regia"/);
});

test('navLabel applies the compact aliases only in compact mode and never invents keys', () => {
  for (const [key, alias] of [['bookings', 'bookingsShort'], ['diary', 'diaryNav'], ['deviations', 'deviationsShort'],
    ['progress', 'progressShort']]) {
    assert.equal(navLabel(key, { compact: true }), alias);
    assert.equal(navLabel(key), key);
    assert.ok(Object.hasOwn(messages.it, alias) && Object.hasOwn(messages.en, alias), alias);
  }
  // The register has no plain key of its own: clientMessages is used in every mode.
  assert.equal(navLabel('client_messages'), 'clientMessages');
  assert.equal(navLabel('client_messages', { compact: true }), 'clientMessages');
  assert.equal(navLabel('tasks'), 'tasks');
  assert.equal(navLabel('tasks', { compact: true }), 'tasks');
});

test('ITP and Punch list are the epic views in the shell; Lookahead and Exceptions live in La Regia', () => {
  assert.equal(NAV_ITEMS.includes('itp'), true);
  assert.equal(NAV_ITEMS.includes('punch'), true);
  assert.equal(NAV_ITEMS.includes('lookahead'), true);
  assert.equal(NAV_ITEMS.includes('exceptions'), true);
  const regia = NAV_HUBS.find(hub => hub.id === 'regia').items;
  assert.deepEqual(regia, ['today', 'exceptions', 'overview', 'lookahead']);
  assert.deepEqual(navHubs({ quality: true }).find(hub => hub.id === 'regia').items,
    ['today', 'exceptions', 'overview', 'lookahead']);
  // Exceptions is not aliased to quality or tasks (S4-I1): denying tasks
  // hides only lookahead from La Regia.
  assert.deepEqual(navHubs({ tasks: false }).find(hub => hub.id === 'regia').items, ['today', 'exceptions', 'overview']);
  const assurance = NAV_HUBS.find(hub => hub.id === 'assurance').items;
  assert.equal(assurance[0], 'itp');
  assert.deepEqual(navHubs({ quality: true }).find(hub => hub.id === 'assurance').items.slice(0, 4),
    ['itp', 'wirs', 'quality', 'punch']);
  assert.equal(navLabel('exceptions'), 'exceptions');
  assert.equal(messages.it.exceptions, 'Eccezioni');
  assert.equal(messages.en.exceptions, 'Exceptions dashboard');
  assert.equal(navLabel('lookahead'), 'lookahead');
  assert.equal(messages.it.lookahead, 'Lookahead settimanale');
  assert.equal(messages.en.lookahead, 'Weekly lookahead');
  assert.equal(navLabel('itp'), 'itp');
  assert.equal(navLabel('punch'), 'punch');
  assert.equal(messages.it.itp, 'Punti ITP');
  assert.equal(messages.en.itp, 'ITP points');
  assert.equal(messages.it.punch, 'Elenco pendenze (Punch list)');
  assert.equal(messages.en.punch, 'Punch list');
});

test('the shell keeps no navigation state: no sa-nav-open, no storage in the pure module', async () => {
  assert.doesNotMatch(source, /sa-nav-open|NAV_OPEN_KEY|navOpen/);
  assert.doesNotMatch(manifest, /sa-nav-open|navigation-state/);
  const pure = await readFile(new URL('../app/navigation.mjs', import.meta.url), 'utf8');
  assert.doesNotMatch(pure, /localStorage|sessionStorage|document\.|window\./);
});

// ---------------------------------------------------------------------------
// F-20: the navigation mirrors the real read permission of the role
// ---------------------------------------------------------------------------

test('F-20: a viewer loses certifications from every navigation point; S5 leaves no HSE entry to any role', () => {
  // The filter is the real permission, not a cosmetic hide: the server denies both reads to the viewer.
  assert.equal(corePermissions('viewer').hse, false);
  assert.equal(corePermissions('viewer').certifications, false);
  // S5: specialised HSE is outside the initial scope, so the hubs carry no
  // entry for it in any grant state; the viewer loses certifications by role.
  const denied = ['certifications'];
  const grants = { quality: true, documents: true, logistics: true, workforce_presence: true, registry: true };
  const links = html => [...html.matchAll(/href="#([^"]+)"/g)].map(match => match[1]);
  const hubs = role => navHubs(grants, role);
  // Desktop: the hub bar and the sub-strip of the active hub. Mobile: the bottom bar and the «Altro» sheet.
  const desktop = role => {
    const list = hubs(role), active = list.find(hub => hub.id === 'assurance');
    return renderHubBar({ hubs: list, activeId: active.id, t: t('it') })
      + renderSubStrip({ hub: active, view: 'quality', icon, t: t('it') });
  };
  const mobile = role => renderMobileNav({ modules: grants, view: 'today', icon, t: t('it'), role })
    + renderMoreMenu({ modules: grants, icon, t: t('it'), role });
  const owner = hubs();
  const assurance = owner.find(hub => hub.id === 'assurance').items;
  assert.ok(!assurance.includes('hse'), 'the excluded view has no hub entry');
  assert.ok(assurance.includes('certifications'), 'the model keeps certifications');
  // A viewer member keeps every other link, in the same order, and loses only the denied view.
  assert.deepEqual(hubs('viewer'), owner
    .map(hub => ({ ...hub, items: hub.items.filter(item => !denied.includes(item)) }))
    .filter(hub => hub.items.length));
  for (const html of [desktop('viewer'), mobile('viewer')]) for (const key of denied) assert.ok(!links(html).includes(key), key);
  assert.deepEqual(links(desktop('viewer')), links(desktop()).filter(key => !denied.includes(key)));
  assert.deepEqual(links(mobile('viewer')), links(mobile()).filter(key => !denied.includes(key)));
  // A denied view reached by deep link activates no hub for the viewer.
  assert.equal(hubs('viewer').find(hub => hub.items.includes('certifications')), undefined);
  // The other roles, and the role-less model used by the owner matrix, are untouched.
  for (const role of ['owner', 'editor', 'verifier', 'demo_user', null, undefined]) {
    assert.deepEqual(hubs(role), owner);
    assert.deepEqual(links(desktop(role)), links(desktop()));
    assert.deepEqual(links(mobile(role)), links(mobile()));
  }
  assert.deepEqual(roleVisibleViews(['hse', 'certifications', 'tasks'], 'viewer'), ['tasks']);
  assert.deepEqual(roleVisibleViews(['hse', 'certifications', 'tasks'], 'owner'), ['hse', 'certifications', 'tasks']);
});

test('F-20: a deep link to #hse or #certifications shows the permission page and requests no data', () => {
  const renderer = source.slice(source.indexOf('function renderCore()'), source.indexOf('// Sorting and per-column'));
  const run = ({ view, role, offline = false }) => {
    const calls = [], main = { html: '', insertAdjacentHTML(position, html) { this.html += html; }, setAttribute() {} };
    const context = createContext({
      messages, language: 'it', view, siteId: 'site-1', session: { user: { id: 'user-1' } },
      offline, navigator: { onLine: !offline }, columnFiltersOn: false, coreFilters: {}, hseView: 'register',
      hseAssetDetail: { id: '', expanded: new Set() },
      $: selector => selector === '#main' ? main : null,
      heading: () => '<h1>View</h1>', button: () => '',
      empty: (title, subtitle) => `<p class="empty">${messages.it[title]}${messages.it[subtitle]}</p>`,
      t: key => messages.it[key], esc: value => String(value ?? ''),
      moduleVisible: () => true, renderHseViewToggle: () => '<div class="view-toggle"></div>',
      moduleResources: { certifications: ['certifications', 'employees', 'certificationsExpiring'], hse: ['hse', 'hseAssets'] },
      coreResource: name => { calls.push(name); return { pending: true, name }; },
      role: () => role, permissions: () => corePermissions(role),
    });
    runInContext(renderer, context);
    runInContext('renderCore()', context);
    return { calls, html: main.html };
  };
  const hints = { hse: messages.it.hseRestricted, certifications: messages.it.moduleUnavailableHint };
  // The denial does not depend on connectivity and never reaches the loaders.
  for (const view of ['hse', 'certifications']) for (const offline of [false, true]) {
    const denied = run({ view, role: 'viewer', offline });
    assert.deepEqual(denied.calls, [], `${view} (offline=${offline}) requests no data`);
    assert.match(denied.html, /<p class="empty">/);
    assert.ok(denied.html.includes(messages.it.forbidden), `${view} shows the permission page`);
    assert.ok(denied.html.includes(hints[view]), `${view} keeps an existing hint`);
    assert.doesNotMatch(denied.html, /view-toggle/);
    assert.ok(!denied.html.includes(messages.it.coreOnlineOnly), `${view} is denied, not "online only"`);
  }
  // The roles that can read keep the existing behaviour: the data is requested.
  for (const role of ['owner', 'editor', 'verifier', 'demo_user']) {
    assert.deepEqual(run({ view: 'hse', role }).calls, ['hse']);
    assert.deepEqual(run({ view: 'certifications', role }).calls, ['certifications', 'employees', 'certificationsExpiring']);
  }
  // S5: the excluded view shows its explicit scope notice whenever the session
  // module map carries hse:false, for every role, online and offline.
  const excludedRun = ({ role, offline = false }) => {
    const calls = [], main = { html: '', insertAdjacentHTML(position, html) { this.html += html; }, setAttribute() {} };
    const context = createContext({
      messages, language: 'it', view: 'hse', siteId: 'site-1', session: { user: { id: 'user-1' } },
      offline, navigator: { onLine: !offline }, columnFiltersOn: false, coreFilters: {}, hseView: 'register',
      hseAssetDetail: { id: '', expanded: new Set() },
      $: selector => selector === '#main' ? main : null,
      heading: () => '<h1>View</h1>', button: () => '',
      empty: (title, subtitle) => `<p class="empty">${messages.it[title]}${messages.it[subtitle]}</p>`,
      t: key => messages.it[key], esc: value => String(value ?? ''),
      moduleVisible: () => false, renderHseViewToggle: () => '<div class="view-toggle"></div>',
      moduleResources: { hse: ['hse', 'hseAssets'] },
      coreResource: name => { calls.push(name); return { pending: true, name }; },
      role: () => role, permissions: () => corePermissions(role),
    });
    runInContext(renderer, context);
    runInContext('renderCore()', context);
    return { calls, html: main.html };
  };
  for (const role of ['owner', 'editor', 'verifier', 'viewer']) for (const offline of [false, true]) {
    const denied = excludedRun({ role, offline });
    assert.deepEqual(denied.calls, [], `hse (offline=${offline}) requests no data`);
    assert.ok(denied.html.includes(messages.it.hseOutOfScope), 'explicit exclusion notice');
    assert.ok(denied.html.includes(messages.it.hseOutOfScopeHint), 'exclusion hint');
    assert.doesNotMatch(denied.html, /view-toggle/);
    assert.ok(!denied.html.includes(messages.it.coreOnlineOnly), 'excluded, not "online only"');
  }
});

// ---------------------------------------------------------------------------
// renderChrome wiring (source level): hub bar, sub-strip, bottom bar, D4
// ---------------------------------------------------------------------------

test('renderChrome routes the shell between the hub bar, the sub-strip and the six-slot bottom bar', () => {
  assert.match(source, /const nav = \$\('#navigation'\);\s*\n\s*const subnav = \$\('#hub-subnav'\);\s*\n\s*const hubs = navHubs\(currentModules\(\), role\(\)\);\s*\n\s*const activeHub = hubs\.find\(hub => hub\.items\.includes\(view\)\) \?\? null;/);
  assert.match(source, /const compact = window\.matchMedia\('\(width < 640px\)'\)\.matches;/);
  assert.match(source, /if \(compact\) \{\s*\n\s*nav\.innerHTML = renderMobileNav\(\{ modules: currentModules\(\), view, icon, t, role: role\(\) \}\);\s*\n\s*subnav\.innerHTML = '';/);
  assert.match(source, /nav\.innerHTML = renderHubBar\(\{ hubs, activeId: activeHub\?\.id, t \}\);/);
  // The sub-strip only appears with two or more visible views of the active hub.
  assert.match(source, /subnav\.innerHTML = activeHub && activeHub\.items\.length >= 2 \? renderSubStrip\(\{ hub: activeHub, view, icon, t \}\) : '';/);
  assert.match(source, /nav\.setAttribute\('aria-label', t\('nav'\)\)/);
  assert.match(source, /subnav\.setAttribute\('aria-label', t\('hubViewsLabel'\)\)/);
  assert.match(source, /nav\.hidden = !accountReady && !appChromeLoading;/);
  assert.match(source, /subnav\.hidden = !subnav\.innerHTML \|\| \(!accountReady && !appChromeLoading\);/);
  // The view row carries the current view's label (mobile row-2 title).
  assert.match(source, /const viewTitle = \$\('#view-title'\);\s*\n\s*if \(viewTitle\) viewTitle\.textContent = session \? t\(navLabel\(view\)\) : '';/);
  // The pill carries the real state: offline, a non-empty pending queue, or
  // online; the markup is shared between the two call sites.
  assert.match(source, /networkState\.dataset\.state = offline \? 'offline' : \(pendingOps\.length \? 'pending' : 'online'\);/);
  assert.match(source, /networkState\.innerHTML = networkStateMarkup\(\);/);
  assert.match(source, /function networkStateMarkup\(\) \{\s*\n\s*if \(offline\) return `<span aria-hidden="true">▲<\/span> \$\{t\('offline'\)\}`;/);
  // Connectivity events call renderOffline() without re-rendering chrome: the
  // pill must follow the same state there (and tolerate minimal test contexts).
  assert.match(source, /function renderOffline\(\) \{[\s\S]{0,400}const networkState = typeof \$ === 'function' \? \$\('#network-state'\) : null;[\s\S]{0,200}networkState\.dataset\.state = offline \? 'offline' : \(pendingOps\.length \? 'pending' : 'online'\);/);
});

test('an empty hash navigates to #today and nav clicks cover hub bar, sub-strip and Altro', () => {
  assert.match(source, /view = initialView\(\{ width: window\.innerWidth, hash: next \? `#\$\{next\}` : '#today' \}\);/);
  assert.match(source, /const navAnchor = event\.target\.closest\?\.\('#navigation a, #hub-subnav a, \.more-nav a'\);/);
  assert.match(source, /'more-nav': \(\) => \{\s*\n\s*showModal\(t\('more'\), `<nav class="more-nav" aria-label="\$\{t\('more'\)\}">\$\{renderMoreMenu\(\{ modules: currentModules\(\), icon, t, role: role\(\) \}\)\}<\/nav>`\);/);
});

test('D4: sites and reporting stay out of the hubs and enter from the overview and the settings', () => {
  assert.match(source, /const shortcuts = `<nav class="overview-shortcuts" aria-label="\$\{t\('hubNavLabel'\)\}">`\s*\n\s*\+ `<a href="#sites">\$\{t\('manageSites'\)\}<\/a>`\s*\n\s*\+ \(moduleVisible\('reporting'\) \? `<a href="#reporting">\$\{t\('reporting'\)\}<\/a>` : ''\)/);
  assert.match(source, /const reportingEntry = session && moduleVisible\('reporting'\)\s*\n\s*\? `<section class="settings-reporting"><h3>\$\{t\('reporting'\)\}<\/h3><p class="note">\$\{t\('reportingEntryHint'\)\}<\/p><a href="#reporting">\$\{t\('reporting'\)\}<\/a><\/section>`/);
  // The owner matrix and the role presets still grant sites and reporting.
  assert.match(source, /function ownerAccessModules\(\) \{\s*\n\s*return \[\.\.\.navHubs\(ownerModules\)\.flatMap\(hub => hub\.items\), 'sites', 'reporting', 'workforce_names', 'assets_write'\]/);
  assert.match(source, /function siteRoleModules\(\) \{\s*\n\s*return ownerAccessModules\(\);\s*\n\}/);
});

test('the shell markup carries the hub sub-strip and the network state, and no sidebar', () => {
  assert.doesNotMatch(shell, /<aside class="sidebar">/);
  assert.doesNotMatch(shell, /rail-navigation/);
  assert.match(shell, /<nav id="navigation" aria-label="Main" hidden><\/nav>\s*\n\s*<nav id="hub-subnav" hidden><\/nav>/);
  assert.match(shell, /<span id="network-state" hidden><\/span>/);
  // V2-B: the dark context bar, the view row with the mobile title and the
  // utilities are the only topbar children.
  assert.match(shell, /<div class="topbar-context">\s*\n\s*<div class="site-control" hidden>/);
  assert.match(shell, /<div class="topbar-view">\s*\n\s*<a href="#today" class="brand">/);
  assert.match(shell, /<span id="view-title"><\/span>/);
  assert.match(css, /html\[data-session="none"\] \.topbar-context \{ display: none; \}/);
  assert.doesNotMatch(css, /\.sidebar\s*\{/);
  assert.doesNotMatch(css, /rail-navigation/);
});

test('V2-B route change returns the content to the top without a focus jump (B1)', () => {
  assert.match(source, /closeModal\(\); render\(\);\s*\n\s*if \(typeof window\.scrollTo === 'function'\) window\.scrollTo\(0, 0\);\s*\n\s*\$\('#main'\)\.focus\(\{ preventScroll: true \}\);/);
});

// ---------------------------------------------------------------------------
// Manual pages
// ---------------------------------------------------------------------------

test('every shell view resolves to a non-root manual page in both languages, reporting included', () => {
  const start = source.indexOf('const manualPages = {') + 'const manualPages = '.length;
  const manualPages = new Function(`return (${source.slice(start, source.indexOf('};', start) + 1)});`)();
  const views = new Set([...NAV_HUBS.flatMap(hub => hub.items), 'sites', 'report', 'reporting', 'settings']);
  // S5: hse keeps its manual page even though no hub lists the view any more;
  // a deep link to it shows the explicit exclusion notice.
  views.add('hse');
  assert.deepEqual(Object.keys(manualPages).sort(), [...views].sort());
  for (const [view, path] of Object.entries(manualPages)) {
    for (const language of ['it', 'en']) {
      const url = `https://as76.github.io/SiteAssistant/${language === 'en' ? 'en/' : ''}${path}`;
      assert.match(url, /\/(moduli|guida)\//, `${view} (${language}) must not resolve to the manual root`);
    }
  }
  assert.equal(manualPages.reporting, 'moduli/reporting/');
  assert.equal(manualPages.today, 'moduli/panoramica/');
  assert.equal(manualPages.exceptions, 'moduli/panoramica/');
  assert.equal(manualPages.report, 'moduli/panoramica/');
  assert.equal(manualPages.wirs, 'moduli/qualita/');
  assert.equal(manualPages.itp, 'moduli/qualita/');
  assert.equal(manualPages.punch, 'moduli/qualita/');
});

// ---------------------------------------------------------------------------
// Tokens, contrast, service worker and shared primitives (V1-A/V1-B)
// ---------------------------------------------------------------------------

test('shell tokens use the industrial palette and the base focus ring uses the review blue', () => {
  const live = Object.fromEntries([.../:root\s*\{([^}]+)\}/.exec(css)[1].matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/g)]
    .map(match => [match[1], match[2].trim()]));
  assert.deepEqual(Object.values(live).filter(value => value.startsWith('#')), [
    '#F2F1EC', '#EFEFE5', '#FCFBF8', '#EAE8E0', '#DFDDD3', '#1C2421', '#212F27', '#354639',
    '#F5F6F0', '#CBD5CE', '#1A1D1F', '#4A5056', '#61686F', '#D5D4CC', '#737A76', '#526053',
    '#154D45', '#0F3A34', '#E5F0ED', '#FFFFFF', '#27382C', '#F7F8EF', '#FFC866', '#FFD076', '#FBF3E4',
    '#8C421C', '#462A1A', '#264785', '#EDF2FA', '#991B1B', '#FEF2F2', '#264785', '#FBBF24',
    '#A64B2A', '#FDF1EC', '#155E42', '#E7F4EE',
  ]);
  assert.equal(live['--shadow'], 'none');
  assert.equal(live['--radius-sm'], '3px');
  assert.equal(live['--radius-md'], '5px');
  assert.equal(live['--radius-lg'], '8px');
  assert.match(live['--sans'], /^"IBM Plex Sans"/);
  assert.match(live['--serif'], /^"IBM Plex Sans"/);
  assert.match(live['--mono'], /^"IBM Plex Mono"/);
  assert.match(css, /button:focus-visible,a:focus-visible[^}]+outline:\s*2px solid var\(--focus-light\)/);
  assert.match(css, /@media \(width < 640px\) \{\s*#navigation \{[^}]*position: fixed;[^}]*min-height: 56px/);
  assert.match(css, /@media \(min-width: 640px\)[\s\S]*?\.topbar-navigation #navigation \{ display: flex;/);
});

test('exported tokens agree with the live block and the industrial palette clears AA', async () => {
  const tokens = JSON.parse(await readFile(new URL('../docs/design-system.tokens.json', import.meta.url), 'utf8')).tokens;
  const live = Object.fromEntries([.../:root\s*\{([^}]+)\}/.exec(css)[1].matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/g)]
    .map(match => [match[1], match[2].trim()]));
  assert.deepEqual(tokens, live);
  const resolve = name => {
    let value = live[name], guard = 0;
    while (guard++ < 8) {
      const alias = /^var\((--[a-z0-9-]+)\)$/.exec(value || '');
      if (!alias) return value;
      value = live[alias[1]];
    }
    return value;
  };
  const luminance = hex => hex.slice(1).match(/../g).map(value => parseInt(value, 16) / 255)
    .map(value => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4)
    .reduce((sum, value, index) => sum + value * [0.2126, 0.7152, 0.0722][index], 0);
  const contrast = (foreground, background) => {
    const [light, dark] = [luminance(foreground), luminance(background)].sort((a, b) => b - a);
    return (light + 0.05) / (dark + 0.05);
  };
  // Body and secondary text clear AA on both mineral surfaces; ink-3 is now a
  // readable metadata ink instead of the old sub-4.5 decorative grey.
  for (const surface of ['--bg-canvas', '--surface']) {
    assert.ok(contrast(resolve('--ink'), resolve(surface)) >= 7, `ink on ${surface}`);
    assert.ok(contrast(resolve('--ink-2'), resolve(surface)) >= 4.5, `ink-2 on ${surface}`);
    assert.ok(contrast(resolve('--ink-3'), resolve(surface)) >= 4.5, `ink-3 on ${surface}`);
  }
  // Action, hero CTA and each semantic state pair.
  assert.ok(contrast(resolve('--on-action'), resolve('--action')) >= 4.5);
  assert.ok(contrast(resolve('--on-hero-cta'), resolve('--hero-cta')) >= 4.5);
  assert.ok(contrast(resolve('--review'), resolve('--review-bg')) >= 4.5);
  assert.ok(contrast(resolve('--critical'), resolve('--critical-bg')) >= 4.5);
  assert.ok(contrast(resolve('--warning'), resolve('--warning-bg')) >= 4.5);
  assert.ok(contrast(resolve('--verified'), resolve('--verified-bg')) >= 4.5);
  assert.ok(contrast(resolve('--ink-3'), resolve('--bg-canvas')) >= 4.5);
  assert.ok(contrast(resolve('--amber-border'), resolve('--amber-bg')) >= 4.5);
  assert.ok(contrast(resolve('--amber-ink'), resolve('--amber-bg')) >= 4.5);
  assert.ok(contrast(resolve('--on-dark'), resolve('--shell-dark-2')) >= 4.5);
  // Non-text indicators: control borders and the focus ring.
  assert.ok(contrast(resolve('--rule-2'), resolve('--surface')) >= 3);
  assert.ok(contrast(resolve('--focus-light'), resolve('--amber-bg')) >= 3);
  const stateLabel = /\.notebook-state\s*\{([^}]*)\}/.exec(css)[1];
  assert.match(stateLabel, /color:\s*var\(--ink-2\)/);
  assert.doesNotMatch(stateLabel, /--ink-3/);
});

test('service worker precaches every self-hosted IBM Plex face used by the industrial shell', () => {
  for (const family of ['sans', 'mono']) {
    const weights = family === 'sans' ? ['400', '500', '600', '700'] : ['400', '500', '600'];
    for (const weight of weights) for (const subset of ['latin', 'latin-ext']) {
      assert.ok(worker.includes(`./assets/fonts/plex-${family}-${weight}-${subset}.woff2`), `plex-${family}-${weight}-${subset}.woff2`);
    }
  }
  const version = Number(/const VERSION = 'siteassistant-v15-(\d+)'/.exec(worker)?.[1]);
  assert.ok(version >= 98, `cache version ${version} must follow the font precache`);
  assert.ok(worker.includes("'./navigation.mjs'"), 'the shell precaches the navigation module');
});

test('the hub bar, the sub-strip and the bottom bar are styled on the industrial tokens', () => {
  // Bottom bar (<640px): fixed row with thumb-friendly items and >=8px gaps.
  assert.match(css, /@media \(width < 640px\) \{\s*#navigation \{\s*position: fixed; inset: auto 0 0; z-index: 30;\s*display: flex; min-height: 56px; gap: 8px/);
  assert.match(css, /@media \(width < 640px\)[\s\S]*?#navigation :is\(a, \.nav-more\) \{\s*flex: 1 1 0;[^}]*min-height: 55px/);
  assert.match(css, /@media \(max-width: 359\.98px\) \{\s*#navigation :is\(a, \.nav-more\) \{ font-size: 10\.5px; \}/);
  assert.match(css, /\.shell:has\(#navigation:not\(\[hidden\]\)\) \{ padding-bottom: calc\(56px \+ env\(safe-area-inset-bottom\)\); \}/);
  // Hub bar (>=640px): a flex row in the grid's nav area, 2.5px active
  // indicator, overflow-x without wrap.
  assert.match(css, /@media \(min-width: 640px\)[\s\S]*?\.topbar-navigation #navigation \{ display: flex; overflow-x: auto;[^}]*grid-area: nav/);
  assert.match(css, /\.topbar-navigation #navigation :is\(a, \.nav-more\) \{\s*gap: 6px; min-height: 46px;[^}]*border-bottom: 2\.5px solid transparent/);
  // Sub-strip: >=640px only, 44px touch items (tablet), current view underlined.
  assert.match(css, /@media \(min-width: 640px\)[\s\S]*?\.topbar-navigation #hub-subnav \{ display: flex; overflow-x: auto;[^}]*background: var\(--surface-2\); \}/);
  assert.match(css, /#hub-subnav a \{\s*display: inline-flex; align-items: center; gap: 6px; min-height: 44px/);
  assert.match(css, /#hub-subnav a\[aria-current="page"\] \{[^}]*box-shadow: inset 0 -2px 0 var\(--action\)/);
  // The «Altro» sheet groups its sections under small uppercase headings.
  assert.match(css, /\.more-nav \.more-section h3 \{\s*margin: 14px 0 4px; font-size: 11px;[^}]*text-transform: uppercase/);
});

test('V2-B shell grid: dark context bar, two-row mobile header, 36px fine-pointer sub-strip', () => {
  // The topbar is a grid: context row + view/actions rows on phones.
  assert.match(css, /\.topbar \{\s*position: sticky; top: 0; z-index: 15;\s*display: grid;\s*grid-template-columns: minmax\(0, 1fr\) auto;\s*grid-template-rows: 44px 44px;\s*grid-template-areas: "context context" "view actions"/);
  assert.match(css, /\.topbar-context \{\s*grid-area: context;[^}]*background: var\(--shell-context\)/);
  // Tablet keeps the 44px context row and the 46px hub bar; desktop tightens
  // to 40/48 and the sub-strip back to 36px for the fine pointer.
  assert.match(css, /@media \(min-width: 640px\)[\s\S]*?\.topbar \{ grid-template-rows: 44px auto; grid-template-areas: "context actions" "nav nav"; \}/);
  assert.match(css, /@media \(min-width: 1024px\)[\s\S]*?\.topbar \{ grid-template-rows: 40px auto; \}/);
  assert.match(css, /@media \(min-width: 1024px\)[\s\S]*?\.topbar-navigation \{ grid-template-rows: 48px auto; \}/);
  assert.match(css, /@media \(min-width: 1024px\)[\s\S]*?\.topbar-navigation #hub-subnav a \{ min-height: 36px; \}/);
  // The loading reservation follows the new shell and stays under the gates.
  assert.match(css, /\.topbar\.chrome-loading \{ min-height: 89px; \}/);
  // B2: the Oggi rows opt out of the notebook button border; the blocked
  // badge keeps its intrinsic width.
  assert.match(css, /\.notebook button:not\(\.work-row-main, \.handover-open\) \{[^}]*border: 1px solid var\(--rule-2\)/);
  assert.match(css, /\.today-block-head \{ display: grid; gap: 3px; justify-items: start; \}/);
  // B4: the overview shortcuts and the settings reporting link reach 44px.
  assert.match(css, /\.overview-shortcuts a\{[^}]*min-height:44px/);
  assert.match(css, /\.settings-reporting a \{ min-height: 44px/);
});

test('manual link keeps its tap target and alignment in the top-bar actions', () => {
  assert.match(css, /\.manual-link\s*\{[^}]*display: inline-flex[^}]*align-items: center/);
  assert.match(css, /\.topbar-actions button, \.manual-link \{ min-height: 44px; min-width: 44px; \}/);
});

test('sortable table headers keep columnheader semantics and sort through an inner button', () => {
  // REN-07: the cell stays a header; the control is a native button inside it.
  assert.match(source, /sortButton\.className = 'th-sort'/);
  assert.doesNotMatch(source, /th\.setAttribute\('role', 'button'\)/);
  assert.doesNotMatch(source, /th\.setAttribute\('tabindex', '0'\)/);
  assert.match(css, /\.core-table th\.sortable \.th-sort[^{]*\{[^}]*min-height: 44px/);
  assert.match(css, /\.core-table th\[data-sort="asc"\] \.th-sort::after[^{]*\{[^}]*content: "▲"/);
});

test('secondary registers resolve their status palettes to the industrial tokens', () => {
  for (const [selector, token] of [
    ['.badge.cert-status-expired', '--critical-bg'],
    ['.badge.cert-status-expiring', '--amber-bg'],
    ['.badge.core-status-in_use', '--action-tint'],
    ['.badge.core-status-high', '--amber-bg'],
    ['.badge.wir-status-failed', '--critical-bg'],
    ['.badge.correspondence-due-overdue', '--amber-bg'],
    ['.badge.quality-severity-critical', '--critical-bg'],
  ]) {
    const at = css.lastIndexOf(selector);
    assert.ok(at >= 0, `${selector} must exist`);
    const body = css.slice(at, css.indexOf('}', at));
    assert.match(body, new RegExp(`background:\\s*var\\(${token}\\)`), `${selector} must use ${token}`);
  }
  // Phones: every register card sits on the mineral surface, not on legacy white.
  const phone = /@media \(max-width: 800px\) \{[\s\S]*?\.core-table tr, \.mobile-card-table tr \{[\s\S]*?background: var\(--surface\)/.exec(css);
  assert.ok(phone, 'phone table cards keep the shared surface');
});

test('toolbar checkboxes keep their intrinsic box instead of the field min-width', () => {
  const at = css.lastIndexOf('.toolbar input[type="checkbox"]');
  assert.ok(at >= 0, 'toolbar checkbox rule must exist');
  const body = css.slice(at, css.indexOf('}', at));
  assert.match(body, /min-width:\s*0/);
  assert.match(body, /inline-size:\s*16px/);
});

test('the upcoming Today date column leaves room for a full date', () => {
  const at = css.lastIndexOf('.today-upcoming .today-row');
  assert.ok(at >= 0, 'upcoming Today row rule must exist');
  const body = css.slice(at, css.indexOf('}', at));
  assert.match(body, /grid-template-columns:\s*88px\s+minmax\(0, 1fr\)/);
});

test('V2-C Regia is mobile-first, calm on verified tokens and two-column only from 1024px', () => {
  assert.match(css, /\.calm-banner \{ border-left-color: var\(--verified\); background: var\(--verified-bg\); \}/);
  assert.match(css, /\.today-partial \{ border-left-color: var\(--warning\); background: var\(--warning-bg\); \}/);
  assert.match(css, /@media \(min-width: 1024px\) \{[\s\S]*?\.today-grid \{ grid-template-columns: minmax\(0, 1\.55fr\) minmax\(0, 1fr\); grid-template-areas: "blocker aside" "verify aside" "work quick"; gap: 16px; \}/);
  assert.match(css, /\.today-block-consequence \{[^}]*white-space: nowrap; \}/);
  assert.match(css, /\.today-block \.notebook-primary \{ width: 100%; min-height: 48px; \}/);
});

test('shared operational primitives (op list, meta grid, semantic badges) exist on the industrial tokens', () => {
  const rule = (selector) => {
    const at = css.lastIndexOf(selector);
    assert.ok(at >= 0, `${selector} must exist`);
    return css.slice(at, css.indexOf('}', at));
  };
  // The list: single-rule separators, mineral surface, no shadow, no inner boxes.
  assert.match(rule('.op-list {'), /border:\s*1px solid var\(--rule\)/);
  assert.match(rule('.op-list {'), /border-radius:\s*var\(--radius-md\)/);
  assert.match(rule('.op-list {'), /box-shadow:\s*none/);
  assert.match(rule('.op-row {'), /border-bottom:\s*1px solid var\(--rule\)/);
  assert.match(css, /a\.op-row, button\.op-row, \.op-row:has\(> a\), \.op-row:has\(> button\) \{[^}]*min-height: 54px/);
  assert.match(rule('.op-row.urgent {'), /border-left:\s*4px solid var\(--critical\)/);
  assert.match(rule('.op-row.warn {'), /border-left:\s*4px solid var\(--warning\)/);
  assert.match(rule('.op-row.warn {'), /background:\s*var\(--warning-bg\)/);
  assert.match(rule('.op-row.ok-row {'), /border-left:\s*4px solid var\(--verified\)/);
  // The metadata grid: 1 column on phone, 2 from 640px, 4 from 1024px.
  const meta = css.indexOf('.meta-grid {');
  assert.ok(meta >= 0, '.meta-grid must exist');
  assert.match(css.slice(meta, css.indexOf('}', meta)), /display:\s*grid; grid-template-columns: 1fr/);
  assert.match(css, /@media \(min-width: 640px\) \{\s*\.meta-grid \{ grid-template-columns: repeat\(2, minmax\(0, 1fr\)\); \}\s*\}/);
  assert.match(css, /@media \(min-width: 1024px\) \{\s*\.meta-grid \{ grid-template-columns: repeat\(4, minmax\(0, 1fr\)\); \}\s*\}/);
  assert.match(rule('.meta-grid dt {'), /color:\s*var\(--ink-2\); font-size:\s*var\(--text-meta\)/);
  // The two semantic badges ride on the verified/warning pairs.
  assert.match(rule('.badge.verified {'), /background:\s*var\(--verified-bg\); color:\s*var\(--verified\); border-color:\s*var\(--verified\)/);
  assert.match(rule('.badge.warn {'), /background:\s*var\(--warning-bg\); color:\s*var\(--warning\); border-color:\s*var\(--warning\)/);
  // Reduced motion keeps the skeleton rule and stops every other motion.
  assert.match(css, /@media \(prefers-reduced-motion: reduce\) \{\s*\.skeleton-list span \{ animation: none; opacity: \.8; \}\s*\*, \*::before, \*::after \{\s*animation-duration: 0\.01ms !important;\s*animation-iteration-count: 1 !important;\s*transition-duration: 0\.01ms !important;\s*scroll-behavior: auto !important;/);
});
