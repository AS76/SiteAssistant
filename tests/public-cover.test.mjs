import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createContext, runInContext } from 'node:vm';
import { initialView } from '../app/domain.mjs';
import { messages } from '../app/i18n.mjs';

const source = await readFile(new URL('../app/app.mjs', import.meta.url), 'utf8');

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
  login: ['loginAccessNote', 'privacy', 'cookiePolicy', 'termsOfUse'],
};
const COVER_LABELS = ['heroPreview', 'login'];

// The cover repaint writes one HTML string into #main; these nodes are built from
// that markup so the real template wiring is what the localizer receives.
function coverMain() {
  let html = '';
  const texts = new Map(), labels = new Map(), hrefs = new Map();
  return {
    clientMessagesDirty: false, clientMessagesScope: '',
    setAttribute() {}, focus() {},
    get html() { return html; },
    get innerHTML() { return html; },
    set innerHTML(value) {
      html = value;
      texts.clear(); labels.clear(); hrefs.clear();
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
    },
    querySelectorAll(selector) {
      if (selector === '[data-login-text]') return [...texts.values()];
      if (selector === '[data-login-aria]') return [...labels.values()];
      if (selector === '[data-login-href]') return [...hrefs.values()];
      throw new Error(`unexpected selector: ${selector}`);
    },
    text(key) { return texts.get(key)?.textContent; },
    label(key) { return labels.get(key)?.attributes['aria-label']; },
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
    LOGIN_PANEL_HASH: '#login-panel', initialView,
    window: { innerWidth: width },
    document: {
      body: { classList: { toggle() {} } }, documentElement,
      addEventListener() {}, querySelector: () => null,
    },
    location,
    localStorage: { setItem() {}, getItem: () => null },
    setTimeout: () => 0, clearTimeout() {}, Date: { now: () => 0 },
    operationalDay: () => ({ date: '2026-12-12', shift: 'day' }), dateLabel: value => value,
    $: selector => ({ '#main': main, '#login-form': form, '#login-panel': panel, '#language': languageButton,
      '#modal': { open: false } })[selector],
    t: key => messages[context.language][key],
    esc: String, button: () => '', supportsPasskeys: () => false,
    renderChrome() { rendered++; documentElement.lang = context.language; documentElement.dataset.lang = context.language; },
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
  assert.equal(initialView({ width: 390, hash: context.__routeHash('#login-panel') }), 'today');
  assert.equal(initialView({ width: 1440, hash: context.__routeHash('#login-panel') }), 'overview');
  assert.equal(initialView({ width: 1440, hash: context.__routeHash('#deviations') }), 'deviations');
});
