import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createContext, runInContext } from 'node:vm';
import { initialView } from '../app/domain.mjs';
import { messages } from '../app/i18n.mjs';

const source = await readFile(new URL('../app/app.mjs', import.meta.url), 'utf8');
const css = await readFile(new URL('../app/styles.css', import.meta.url), 'utf8');

// Reads one flat CSS rule by its exact selector; these rules have no nested braces.
function rule(selector) {
  const start = css.indexOf(`${selector} {`);
  assert.ok(start >= 0, `missing rule: ${selector}`);
  const end = css.indexOf('}', start);
  assert.ok(end > start, `unterminated rule: ${selector}`);
  return css.slice(start + selector.length + 2, end);
}

function section(start, end) {
  const from = source.indexOf(start);
  const to = source.indexOf(end, from);
  assert.ok(from >= 0 && to > from, `missing section: ${start} … ${end}`);
  return source.slice(from, to);
}

// Every string the public cover shows, split as the review described it: hero,
// briefing preview (the monitor) and the access panel aside.
const COVER_TEXT = {
  hero: ['invitePill', 'heroTitleA', 'heroTitleB', 'heroLede', 'heroCta', 'heroExplore',
    'heroAccessNote', 'heroStripNote', 'heroStripAccess'],
  preview: ['heroDemoSite', 'heroDemoCode', 'heroDemoBlocked', 'heroDemoTask', 'heroDemoMeta',
    'heroMetricBlocked', 'heroMetricVerify', 'heroMetricManaged', 'heroHandover', 'heroHandoverText'],
  aside: ['loginAsideLine', 'loginAsideNote'],
  login: ['loginAccessNote', 'privacy', 'cookiePolicy', 'conditions', 'controllerContact'],
};
const COVER_LABELS = ['heroPreview', 'login'];

// The cover repaint writes one HTML string into #main; these nodes are built from
// that markup so the real template wiring is what the localizer receives.
function coverMain() {
  let html = '';
  const texts = new Map(), labels = new Map(), hrefs = new Map(), shiftSubs = [];
  return {
    clientMessagesDirty: false, clientMessagesScope: '',
    setAttribute() {}, focus() {},
    get html() { return html; },
    get innerHTML() { return html; },
    set innerHTML(value) {
      html = value;
      texts.clear(); labels.clear(); hrefs.clear(); shiftSubs.length = 0;
      for (const match of value.matchAll(/<[^>]*\sdata-login-text="([^"]+)"[^>]*>([^<]*)</g)) {
        texts.set(match[1], { dataset: { loginText: match[1] }, textContent: match[2] });
      }
      for (const match of value.matchAll(/<[^>]*\sdata-login-aria="([^"]+)"[^>]*>/g)) {
        labels.set(match[1], {
          dataset: { loginAria: match[1] },
          attributes: { 'aria-label': /aria-label="([^"]*)"/.exec(match[0])?.[1] },
          setAttribute(name, next) { this.attributes[name] = next; },
        });
      }
      for (const match of value.matchAll(/<[^>]*\sdata-login-href="([^"]+)"[^>]*>/g)) {
        hrefs.set(match[1], { dataset: { loginHref: match[1] }, href: /href="([^"]*)"/.exec(match[0])?.[1] });
      }
      for (const match of value.matchAll(/<span class="monitor-shift-sub num">([^<]*)<\/span>/g)) {
        shiftSubs.push({ textContent: match[1] });
      }
    },
    querySelectorAll(selector) {
      if (selector === '[data-login-text]') return [...texts.values()];
      if (selector === '[data-login-aria]') return [...labels.values()];
      if (selector === '[data-login-href]') return [...hrefs.values()];
      if (selector === '.monitor-shift-sub') return shiftSubs;
      throw new Error(`unexpected selector: ${selector}`);
    },
    text(key) { return texts.get(key)?.textContent; },
    label(key) { return labels.get(key)?.attributes['aria-label']; },
    shiftSubText() { return shiftSubs[0]?.textContent; },
  };
}

function loginForm({ email = '', password = '' } = {}) {
  const submit = { disabled: false, textContent: '' }, notice = { hidden: true }, error = { hidden: true };
  const toggle = { attributes: {}, setAttribute(name, value) { this.attributes[name] = value; } };
  const elements = {
    email: { value: email, focus(options) { this.focused = options; } },
    password: { type: 'password', value: password },
  };
  return {
    id: 'login-form', dataset: {}, elements, submit, notice, error, toggle,
    querySelector: selector => ({
      '.password-toggle': toggle, '.form-error': error, '[type=submit]': submit, '#login-rate-limit': notice,
    })[selector],
  };
}

test('the cover never offers a public sign-up path: invitation access only', () => {
  const template = section('if (!session && (!loadError || loadError.status === 401)) {', 'if (typeof localizeLogin');
  assert.doesNotMatch(template, /request-access|Richiedi accesso|Registrati|Sign up|sign up/i);
  assert.match(template, /id="login-panel"/);
  assert.match(template, /hero-strip/);
  assert.match(template, /login-legal-links/);
  // The access note and the login note state the invitation-only rule in words.
  assert.match(template, /data-login-text="heroAccessNote"/);
  assert.match(template, /data-login-text="loginAccessNote"/);
});

// Runs the real cover renderer, localizer, language switch and the in-page
// access-panel handlers against a synthetic DOM.
function coverUi({ language = 'it', hash = '', view = 'today', width = 390, values = {} } = {}) {
  const main = coverMain(), form = loginForm(values), documentElement = { dataset: {} };
  const panel = { scrollIntoView(options) { this.scrolled = options; }, querySelector: () => form.elements.email };
  const languageButton = { addEventListener(type, handler) { assert.equal(type, 'click'); languageButton.click = handler; } };
  const languageKey = 'sa-language';
  let rendered = 0, context;
  const location = { hash };
  context = createContext({
    LANGUAGE_KEY: languageKey, language, loginLanguage: undefined, deviceLanguage: undefined,
    session: null, sessionExpiredNotice: false, loading: false, loadError: null, view, siteId: null,
    state: { sites: [], tasks: [], diary: [], attachments: [] }, originContext: undefined, reportPrintIntent: undefined,
    LOGIN_PANEL_HASH: '#login-panel', contactHref: () => '/privacy?lang=it', initialView,
    window: { innerWidth: width, scrollTo() {} },
    document: {
      body: { classList: { toggle() {} } }, documentElement,
      addEventListener() {}, querySelector: () => null,
    },
    location,
    localStorage: { setItem() {}, getItem: () => null },
    setTimeout: () => 0, clearTimeout() {}, Date: { now: () => 0 },
    operationalDay: () => ({ date: '2026-12-12', shift: 'night' }),
    dateLabel: value => new Intl.DateTimeFormat(context.language === 'it' ? 'it-IT' : 'en-GB', { day: '2-digit', month: 'short', year: 'numeric' }).format(new Date(`${value}T12:00:00`)),
    $: selector => ({ '#main': main, '#login-form': form, '#login-panel': panel, '#language': languageButton,
      '#modal': { open: false } })[selector],
    t: key => messages[context.language][key],
    esc: String, button: () => '', supportsPasskeys: () => false,
    renderChrome() { rendered++; documentElement.lang = context.language; documentElement.dataset.lang = context.language; },
    deviceLockHtml: () => '',
    closeModal() {}, toast() {},
  });
  runInContext(section('function localizeLogin', 'let loginRetryUntil'), context);
  runInContext(section('let loginRetryUntil', 'async function passkeyLogin'), context);
  runInContext(section("$('#language').addEventListener('click'", "window.addEventListener('resize'"), context);
  runInContext(section('function render() {', 'function go('), context);
  return {
    context, main, form, panel, location, documentElement, languageButton,
    run: code => runInContext(code, context),
    get renders() { return rendered; },
  };
}

test('the public cover localizes in place when the language switches, keeping the typed form', () => {
  const ui = coverUi({ values: { email: 'synthetic@example.invalid', password: 'Synthetic-password!' } });
  ui.run('render()');
  const markup = ui.main.innerHTML;
  assert.match(markup, /class="cover"/);
  for (const group of Object.values(COVER_TEXT)) {
    for (const key of group) assert.equal(ui.main.text(key), messages.it[key], `it: ${key}`);
  }
  for (const key of COVER_LABELS) assert.equal(ui.main.label(key), messages.it[key], `it: ${key}`);

  ui.languageButton.click();

  assert.equal(ui.context.language, 'en');
  assert.equal(ui.documentElement.lang, 'en');
  for (const group of Object.values(COVER_TEXT)) {
    for (const key of group) assert.equal(ui.main.text(key), messages.en[key], `en: ${key}`);
  }
  for (const key of COVER_LABELS) assert.equal(ui.main.label(key), messages.en[key], `en: ${key}`);
  // In place: same markup, same destination, no repaint of the form.
  assert.equal(ui.main.innerHTML, markup);
  assert.equal(ui.form.elements.email.value, 'synthetic@example.invalid');
  assert.equal(ui.form.elements.password.value, 'Synthetic-password!');

  ui.languageButton.click();

  assert.equal(ui.context.language, 'it');
  for (const key of COVER_TEXT.hero) assert.equal(ui.main.text(key), messages.it[key], `back to it: ${key}`);
  assert.equal(ui.form.elements.email.value, 'synthetic@example.invalid');
});

test('the monitor shift subtitle recomputes the localized date and shift on the language switch', () => {
  const ui = coverUi({ values: {} });
  ui.run('render()');
  // The operational day is pinned at 2026-12-12 with the night shift.
  assert.equal(ui.main.shiftSubText(), `12 dic 2026 · ${messages.it.night}`);
  ui.languageButton.click();
  assert.equal(ui.context.language, 'en');
  assert.equal(ui.main.shiftSubText(), `12 Dec 2026 · ${messages.en.night}`);
  ui.languageButton.click();
  assert.equal(ui.main.shiftSubText(), `12 dic 2026 · ${messages.it.night}`);
});

test('the language switch never reloads the page or drops the draft', () => {
  const handler = section("$('#language').addEventListener('click'", "window.addEventListener('resize'");
  assert.doesNotMatch(handler, /location\.reload|location\.href|location\.assign/);
  assert.match(handler, /localizeLogin\(form\)/);
});

test('hero, preview and aside strings are wired to the localizer through the template', () => {
  const template = section('if (!session && (!loadError || loadError.status === 401)) {', 'if (typeof localizeLogin');
  for (const key of Object.values(COVER_TEXT).flat()) {
    assert.equal((template.match(new RegExp(`data-login-text="${key}"`, 'g')) || []).length, 1, key);
  }
  for (const key of COVER_LABELS) {
    assert.deepEqual([...template.matchAll(new RegExp(`aria-label="\\$\\{esc\\(t\\('${key}'\\)\\)\\}" data-login-aria="${key}"`, 'g'))].length, 1, key);
  }
  // The topbar access link and the cover CTA share one in-page target.
  assert.match(section('const loginLink =', "$('#privacy-link')"), /loginLink\.href = '#login-panel';/);
});

test('the cover CTA scrolls to the access panel without routing, even from a deep link', () => {
  const ui = coverUi({ hash: '#tasks', view: 'tasks', values: { email: 'synthetic@example.invalid', password: 'Synthetic-password!' } });
  const seen = [];
  let prevented = 0;
  ui.context.__click = {
    target: { closest(selector) { seen.push(selector); return { href: '#login-panel' }; } },
    preventDefault() { prevented++; },
  };

  ui.run('handleCoverLinkClick(__click)');

  assert.deepEqual(seen, ['a[href="#login-panel"]']);
  assert.equal(prevented, 1);
  assert.equal(ui.panel.scrolled.block, 'start');
  // The fragment stays out of the router: the deep link and the typed values survive.
  assert.equal(ui.location.hash, '#tasks');
  assert.equal(ui.context.view, 'tasks');
  assert.equal(ui.form.elements.email.value, 'synthetic@example.invalid');
  assert.equal(ui.form.elements.password.value, 'Synthetic-password!');
  assert.equal(ui.form.elements.email.focused, undefined);
});

test('the access panel takes focus only when the email field is still empty', () => {
  const ui = coverUi({ hash: '#today', view: 'today' });
  ui.context.__click = { target: { closest: () => ({}) }, preventDefault() {} };

  ui.run('handleCoverLinkClick(__click)');

  assert.equal(ui.form.elements.email.focused.preventScroll, true);
  assert.equal(ui.location.hash, '#today');
  assert.equal(ui.context.view, 'today');
});

test('a click elsewhere is left to the router and the document handlers', () => {
  const ui = coverUi({ hash: '#tasks', view: 'tasks' });
  let prevented = 0;
  ui.context.__click = { target: { closest: () => null }, preventDefault() { prevented++; } };

  ui.run('handleCoverLinkClick(__click)');

  assert.equal(prevented, 0);
  assert.equal(ui.panel.scrolled, undefined);
});

test('a hashchange to the access panel keeps the current view, the form and never repaints', () => {
  const values = { email: 'synthetic@example.invalid', password: 'Synthetic-password!' };
  const ui = coverUi({ hash: '#login-panel', view: 'tasks', values });
  ui.run('render()');
  const markup = ui.main.innerHTML;
  const renders = ui.renders;

  ui.run('handleRouteChange()');

  assert.equal(ui.context.view, 'tasks');
  assert.equal(ui.renders, renders);
  assert.equal(ui.main.innerHTML, markup);
  assert.equal(ui.panel.scrolled.block, 'start');
  assert.equal(ui.form.elements.email.value, values.email);
  assert.equal(ui.form.elements.password.value, values.password);

  // A real destination still routes as before.
  ui.location.hash = '#deviations';
  ui.run('handleRouteChange()');
  assert.equal(ui.context.view, 'deviations');
  assert.equal(ui.renders, renders + 1);
});

test('a deep link to the access panel keeps the default destination for the viewport', () => {
  const context = createContext({ initialView });
  runInContext(section('const LOGIN_PANEL_HASH', 'let session = null;')
    + '\nglobalThis.__routeHash = routeHash; globalThis.__loginHash = LOGIN_PANEL_HASH;', context);

  assert.equal(context.__loginHash, '#login-panel');
  assert.equal(context.__routeHash('#login-panel'), '');
  assert.equal(context.__routeHash('#tasks'), '#tasks');
  assert.equal(context.__routeHash(''), '');
  // La Regia is the default destination at every viewport width.
  assert.equal(initialView({ width: 390, hash: context.__routeHash('#login-panel') }), 'today');
  assert.equal(initialView({ width: 1440, hash: context.__routeHash('#login-panel') }), 'today');
  assert.equal(initialView({ width: 1440, hash: context.__routeHash('#deviations') }), 'deviations');
});

test('the cover keeps the dark masthead and hides the authenticated shell navigation', () => {
  assert.match(css, /html\[data-session="none"\] \.topbar \{\s*background: var\(--shell-dark\);/);
  assert.match(css, /html\[data-session="none"\] \.topbar-context \{ display: none; \}/);
});

test('the shell markup carries the hub sub-strip and the network state, and no sidebar', async () => {
  const shell = await readFile(new URL('../app/index.html', import.meta.url), 'utf8');
  assert.match(shell, /<nav id="navigation" aria-label="Main" hidden><\/nav>/);
  assert.match(shell, /<nav id="hub-subnav" hidden><\/nav>/);
  assert.match(shell, /<span id="network-state" hidden><\/span>/);
  assert.doesNotMatch(shell, /<aside class="sidebar">/);
  assert.doesNotMatch(shell, /rail-navigation/);
});

// The cover CSS is split across legacy and Rev2 sections; this picks the Rev2
// narrow block that carries the compact 320 layout, brace-matched so the
// assertions below cannot accidentally read a neighbouring media query.
function mediaBlock(query, from) {
  const start = css.indexOf(`@media ${query} {`, from);
  assert.ok(start >= 0, `missing media query: ${query}`);
  let depth = 0;
  for (let index = start; index < css.length; index++) {
    if (css[index] === '{') depth++;
    else if (css[index] === '}' && --depth === 0) return css.slice(start, index + 1);
  }
  assert.fail(`unterminated media query: ${query}`);
}

test('at 320 the shift monitor stays inside the first 844px and the hero keeps one spacing step', () => {
  // The CTA used to carry its own margin-top on top of .hero-actions: at 320 that
  // double gap alone pushed the monitor below the fold.
  assert.doesNotMatch(rule('.hero-cta'), /margin-top/);
  assert.match(rule('.hero-actions'), /margin-top: 24px;/);

  const narrow = mediaBlock('(max-width: 375px)', css.indexOf('Public cover — masthead'));
  // One compact rhythm for the hero: same copy, tighter gaps and paddings.
  assert.match(narrow, /\.cover \.hero \{ gap: 16px; padding-top: 20px; padding-bottom: 16px; \}/);
  assert.match(narrow, /\.invite-pill \{ margin-bottom: 10px; padding: 4px 8px; \}/);
  assert.match(narrow, /\.hero h1 \{ margin-bottom: 10px; \}/);
  assert.match(narrow, /\.hero-lede \{ font-size: 15px; line-height: 1\.4; \}/);
  assert.match(narrow, /\.hero-actions \{ margin-top: 14px; gap: 8px 12px; \}/);
  assert.match(narrow, /\.hero \.hero-access-note \{ margin-top: 8px; margin-bottom: 0; \}/);
  // The monitor keeps every block (head, task, metrics, handover) and only
  // reduces its internal spacing, so it ends above 844 instead of at 968.
  for (const declaration of [
    '.monitor { padding: 14px; }',
    '.monitor-head { gap: 3px; padding-bottom: 8px; }',
    '.monitor-task { margin: 12px 0; padding: 10px 12px; }',
    '.monitor-metrics li { padding: 6px 8px; }',
    '.monitor-shift { margin-top: 8px; padding-top: 8px; }',
  ]) assert.ok(narrow.includes(declaration), declaration);
  // Nothing of the approved composition is hidden to gain the height.
  assert.doesNotMatch(narrow, /\.(hero|monitor|invite-pill|hero-access-note)[^{]*\{[^}]*display: none/);
});
