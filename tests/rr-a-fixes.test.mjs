// Tests for the RR A fixes: version-conflict error copy, the session-expired
// notice in the login branch, and the tap-target rules in the stylesheet.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createContext, runInContext } from 'node:vm';
import { messages } from '../app/i18n.mjs';

const source = await readFile(new URL('../app/app.mjs', import.meta.url), 'utf8');
const stylesheet = await readFile(new URL('../app/styles.css', import.meta.url), 'utf8');

const errorFrom = source.indexOf('const errorKeys = {');
const errorTo = source.indexOf('const wbsPlaceErrorMessage', errorFrom);
assert.ok(errorFrom >= 0 && errorTo > errorFrom, 'error section');
const errorSlice = source.slice(errorFrom, errorTo);

function errorUi(language = 'it') {
  const context = createContext({
    language,
    messages,
    t: key => messages[language][key],
  });
  runInContext(errorSlice, context);
  return literal => runInContext(`errorMessage(${literal})`, context);
}

for (const language of ['it', 'en']) {
  test(`${language}: a stale-version conflict returns the version-conflict copy, not the generic one`, () => {
    const errorMessage = errorUi(language);
    assert.equal(errorMessage("(Object.assign(new Error('syncFailed'), { code: 'STALE_VERSION', status: 409 }))"), messages[language].versionConflict);
    assert.notEqual(errorMessage('({ code: "STALE_VERSION", status: 409, message: "syncFailed" })'), messages[language].syncFailed);
    assert.equal(errorMessage('({ code: "VERSION_MISMATCH", status: 409 })'), messages[language].versionConflict);
    assert.equal(errorMessage('({ code: "CONFLICT", status: 409 })'), messages[language].versionConflict);
    assert.equal(errorMessage('({ code: "SOME_UNKNOWN_CONFLICT", status: 409 })'), messages[language].versionConflict);
  });

  test(`${language}: business conflicts keep their own messages`, () => {
    const errorMessage = errorUi(language);
    for (const [code, key] of [
      ['SHIPMENT_STATUS_CONFLICT', 'shpStatusConflict'],
      ['PO_STATUS_CONFLICT', 'poStatusConflict'],
      ['QUALITY_NCR_CONFLICT', 'qualityErrorConflict'],
      ['CORRESPONDENCE_CONFLICT', 'correspondenceErrorConflict'],
    ]) {
      assert.equal(errorMessage(`({ code: '${code}', status: 409 })`), messages[language][key], code);
    }
    assert.equal(errorMessage('({ code: "INVALID_TRANSITION", status: 409 })'), messages[language].actionDenied);
  });

  test(`${language}: auth-precedence errors are not rewritten as version conflicts`, () => {
    const errorMessage = errorUi(language);
    assert.equal(errorMessage('({ code: "STALE_VERSION", status: 401 })'), messages[language].authRequired);
    assert.equal(errorMessage('({ code: "INVALID_CREDENTIALS", status: 401 })'), messages[language].invalidCredentials);
    assert.equal(errorMessage('({ code: "STALE_VERSION", status: 403 })'), messages[language].forbidden);
    assert.equal(errorMessage('({ code: "STALE_VERSION", status: 429 })'), messages[language].rateLimited);
  });
}

const loginFrom = source.indexOf('if (!session && (!loadError || loadError.status === 401)) {');
const loginTo = source.indexOf('if (loadError)', loginFrom);
assert.ok(loginFrom >= 0 && loginTo > loginFrom, 'login branch');
const loginSlice = source.slice(loginFrom, loginTo);

function loginUi({ flag, language = 'it', loadError = { status: 401 } }) {
  const main = { innerHTML: '' };
  let cached = null;
  main.querySelectorAll = selector => {
    if (selector !== '[data-login-text]') return [];
    if (cached) return cached;
    cached = [];
    for (const match of main.innerHTML.matchAll(/data-login-text="([^"]+)"/g)) {
      cached.push({ dataset: { loginText: match[1] }, textContent: '' });
    }
    return cached;
  };
  const form = { isConnected: true, querySelector: () => ({ hidden: true }) };
  const context = createContext({
    session: null,
    loadError,
    sessionExpiredNotice: flag,
    view: 'overview',
    language,
    messages,
    t: key => messages[language][key],
    esc: String,
    button: () => '',
    supportsPasskeys: () => false,
    deviceLockHtml: () => '',
    contactHref: () => '/privacy?lang=it',
    // The renaissance hero shows the operational day and formats its date.
    dateLabel: value => value,
    operationalDay: () => ({ date: '2026-12-12', shift: 'day' }),
    localizeLogin() {
      for (const element of main.querySelectorAll('[data-login-text]')) {
        element.textContent = messages[language][element.dataset.loginText] ?? '';
      }
    },
    $: selector => (selector === '#login-form' ? form : main),
  });
  runInContext(`(() => { ${loginSlice} })()`, context);
  return { main, elements: main.querySelectorAll('[data-login-text]') };
}

for (const language of ['it', 'en']) {
  test(`${language}: the login branch renders the authRequired notice on the session-expiry path`, () => {
    const { main, elements } = loginUi({ flag: true, language });
    const notice = elements.find(element => element.dataset.loginText === 'authRequired');
    assert.ok(notice, 'authRequired element present');
    assert.equal(notice.textContent, messages[language].authRequired);
    assert.ok(main.innerHTML.indexOf('session-expired-notice') < main.innerHTML.indexOf('name="email"'));
  });

  test(`${language}: the login branch shows no expiry notice on a fresh login`, () => {
    const { elements } = loginUi({ flag: false, language });
    assert.ok(!elements.some(element => element.dataset.loginText === 'authRequired'));
  });
}

test('the session-expired notice is only set for a live session rejected with 401', () => {
  assert.match(source, /onUnauthorized: \(\) => \{ if \(session\) sessionExpiredNotice = true; clearSession\(true\); \}/);
});

test('a fresh login clears the session-expired flag', () => {
  assert.match(source, /sessionExpiredNotice = false; await forgetActive\(\); clearSession\(\); accountChannel/);
  assert.match(source, /clearDeviceLock\(\); sessionExpiredNotice = false; await forgetActive\(\);/);
  assert.match(source, /session = await freshApi\.me\(\); actor = session\.user\.name; offline = false; sessionExpiredNotice = false;/);
});

test('pending offline operations are kept, not cleared, on the session-expiry path', () => {
  assert.match(source, /if \(!sessionExpiredNotice\) pendingOps = \[\];/);
  assert.match(source, /const review = signedIn \? pendingOps\.filter/);
  assert.match(source, /signedIn \? ` \$\{button\('syncNow', 'sync-now'\)\}` : ''/);
});

test('the session-expired notice is wired through the login localizer', () => {
  const notice = source.slice(source.indexOf('if (!session && (!loadError'), source.indexOf('if (loadError)'));
  assert.match(notice, /class="session-expired-notice"[^>]*data-login-text="authRequired"/);
  assert.match(source, /function localizeLogin\(form\) \{[\s\S]*?querySelectorAll\('\[data-login-text\]'\)/);
});

test('tap-target min-heights are declared in the stylesheet', () => {
  assert.match(stylesheet, /\.topbar-brand \.brand, \.sidebar \.brand \{ min-height: 44px/);
  assert.match(stylesheet, /#logout \{ min-width: 44px; min-height: 44px/);
  assert.match(stylesheet, /#demo-feedback \{[^}]*min-height: 44px/);
  assert.match(stylesheet, /\.topbar-actions button, \.manual-link \{ min-height: 44px/);
  assert.match(stylesheet, /\.more-nav a \{ min-height: 44px/);
  // The renaissance legal footer carries plain links: the 44px target moved
  // from the old .text-button controls to .site-footer-links a.
  assert.match(stylesheet, /\.site-footer-links a \{[^}]*min-height: 44px/);
});

test('the version-conflict copy is present in both languages', () => {
  for (const language of ['it', 'en']) {
    assert.ok(messages[language].versionConflict.length > 20, language);
  }
  assert.equal(messages.it.versionConflict, 'Il record è cambiato tra la lettura e la scrittura. Ricarica e riprova.');
  assert.equal(messages.en.versionConflict, 'Record changed by another client. Reload and retry.');
});

test('session expiry during queue replay keeps the pendingOps badge', async () => {
  const { readFile, writeFile } = await import('node:fs/promises');
  const { runInNewContext } = await import('node:vm');
  const source = await readFile(new URL('../app/app.mjs', import.meta.url), 'utf8');
  const start = source.indexOf('async function refreshPending()');
  const end = source.indexOf('async function loadPages(');
  const fragment = source.slice(start, end);
  let pendingOps = [{ id: 'op-1', status: 'pending' }, { id: 'op-2', status: 'failed', error: { code: 'INTERNAL' } }];
  const calls = [];
  const context = {
    sessionExpiredNotice: true,
    pendingOps,
    storageReady: true,
    offlineScope: undefined,
    state: { sites: [], tasks: [], diary: [], attachments: [] },
    listOps: async scope => { calls.push(['listOps', scope]); return []; },
    overlayPending: (state, ops) => ({ ...state, pendingOps: ops === undefined ? [] : ops, pendingCount: (ops ?? []).length }),
  };
  const result = await runInNewContext(fragment + 'refreshPending();', context);
  assert.deepEqual(context.pendingOps.length, 2, 'pendingOps must be preserved on the session-expiry path');
  assert.equal(calls.length, 0, 'listOps must not be called on the session-expiry path');
});
