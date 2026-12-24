import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { runInNewContext } from 'node:vm';
import { createServer } from '../server/http.mjs';
import { createUser } from '../server/create-user.mjs';
import { changePermission, INVITATION_PERMISSION } from '../server/admin.mjs';
import { passwordResetLink, RESET_TTL } from '../server/signup.mjs';
import { welcomeEmail } from '../server/auth-mail.mjs';
import { FRAGMENT_LINK_CUTOVER, INVITATION_AND_DECISION_TTL, LEGACY_QUERY_LINK_SUNSET } from '../server/token-links.mjs';
import { openTestDb } from './helpers/db.mjs';
import { requestListener } from './helpers/auth.mjs';
import { NOTICE_URL, approvedPrivacyConfig, useNoticeUrl } from './helpers/privacy.mjs';
import { approvedRequest } from './helpers/invitation-ledger.mjs';

const PUBLIC_URL = 'https://app.example.invalid';
const PASSWORD = 'Synthetic-old-password!';
const NEW_PASSWORD = 'Synthetic-new-password!';
const RESET_EMAIL = 'reset@example.invalid';
const INVITE_EMAIL = 'invitee@example.invalid';
const ADMIN_EMAIL = 'administrator@example.invalid';

async function fixture(t, { privacyConfig = approvedPrivacyConfig() } = {}) {
  const opened = await openTestDb();
  t.after(opened.close);
  const previous = {};
  for (const [key, value] of Object.entries({ INVITATIONS_OPEN: '1', ACCESS_REQUESTS_OPEN: '1', PASSWORD_RESET_COOLDOWN_SECONDS: '0' })) {
    previous[key] = process.env[key];
    process.env[key] = value;
  }
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  useNoticeUrl(t, NOTICE_URL);
  const db = opened.db;
  await createUser(db, { email: RESET_EMAIL, name: 'Synthetic reset user', password: PASSWORD });
  await createUser(db, { email: ADMIN_EMAIL, name: 'Synthetic administrator', password: PASSWORD });
  await changePermission(db, 'grant', INVITATION_PERMISSION, ADMIN_EMAIL);
  const mail = [];
  const options = {
    mailer: async message => { mail.push(message); }, publicUrl: PUBLIC_URL,
    privacyConfig,
  };
  const request = requestListener(createServer(db, options));
  return {
    db, mail, request,
    resetRateLimits() { this.request = requestListener(createServer(db, options)); },
  };
}

const mailedUrl = message => new URL(message.text.match(/https:\/\/\S+/)[0]);
const fragment = url => new URLSearchParams(url.hash.slice(1));
const storageApi = storage => typeof storage?.getItem === 'function' ? storage : ({
  getItem: key => storage.get(key) ?? null,
  setItem: (key, value) => storage.set(key, String(value)),
  removeItem: key => storage.delete(key),
});
function inlineScript(html) {
  const lower = html.toLowerCase();
  const opening = '<script>';
  const start = lower.lastIndexOf(opening);
  assert.notEqual(start, -1, 'inline script opening tag');
  const content = start + opening.length;
  const end = lower.indexOf('</script>', content);
  assert.ok(end > content, 'inline script closing tag');
  return html.slice(content, end);
}
const resetPost = (request, token, password = NEW_PASSWORD, confirmation = password, lang = 'en') => request('/api/auth/reset', {
  method: 'POST',
  headers: { 'content-type': 'application/x-www-form-urlencoded' },
  rawBody: new URLSearchParams({ token, password, confirmation, lang }).toString(),
});

async function forgot(f, language = 'en') {
  const response = await f.request('/api/auth/forgot', {
    method: 'POST', body: { email: RESET_EMAIL, language },
  });
  assert.equal(response.status, 202);
  return mailedUrl(f.mail.at(-1));
}

function runResetPage(t, f, page, href, sessionStorage) {
  const script = inlineScript(page.body);
  const digest = createHash('sha256').update(script).digest('base64');
  assert.match(page.headers['content-security-policy'], new RegExp(`script-src 'sha256-${digest.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}'`));
  assert.match(page.headers['content-security-policy'], /connect-src 'self'/);
  const hasForm = page.body.includes('<form');
  const button = { textContent: '', disabled: false };
  let submit;
  const form = hasForm ? {
    action: '/api/auth/reset',
    elements: {
      token: { value: '' }, lang: { value: '' }, password: { value: '' }, confirmation: { value: '' },
    },
    hidden: false,
    querySelector: () => button,
    addEventListener: (_, listener) => { submit = listener; },
  } : null;
  const nodes = new Map(['#reset-title', '#reset-password-label', '#reset-confirmation-label', '#password-rule']
    .map(selector => [selector, { textContent: '' }]));
  const alert = {
    textContent: '', role: page.body.includes('role="status"') ? 'status' : 'alert',
    setAttribute(name, value) { if (name === 'role') this.role = value; },
  };
  const main = {
    dataset: {
      state: page.body.match(/data-state="([^"]+)"/)[1],
      expired: 'This link is invalid, expired or has already been used.',
      unavailable: 'Password reset is temporarily unavailable. Try again later.',
    },
  };
  const replaced = [], navigations = [], submissions = [];
  let lastResponse;
  runInNewContext(script, {
    document: {
      documentElement: { lang: 'en' },
      querySelector: selector => selector === 'main' ? main : selector === 'form' ? form
        : selector === '#reset-message' ? alert : nodes.get(selector),
    },
    location: { href, replace: target => navigations.push(target) },
    history: { replaceState: (_, __, target) => replaced.push(target) },
    sessionStorage: storageApi(sessionStorage),
    FormData: function () {
      return ['token', 'lang', 'password', 'confirmation'].map(name => [name, form.elements[name].value]);
    },
    DOMParser: class {
      parseFromString(html) {
        return {
          querySelector: selector => {
            if (selector === 'main') return { dataset: { state: html.match(/data-state="([^"]+)"/)?.[1] } };
            if (selector === '#reset-message') {
              return { textContent: html.match(/<p id="reset-message"[^>]*>([^<]*)<\/p>/)?.[1] ?? '' };
            }
            return null;
          },
        };
      }
    },
    fetch: async (path, options) => {
      assert.equal(path, '/api/auth/reset');
      assert.ok(!path.includes('token'));
      const rawBody = options.body.toString();
      submissions.push(new URLSearchParams(rawBody));
      const result = await f.request(path, {
        method: options.method, rawBody,
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
      });
      lastResponse = result;
      return { status: result.status, ok: result.status >= 200 && result.status < 300, text: async () => result.body };
    },
    URL, URLSearchParams,
  });
  return {
    form, alert, main, replaced, navigations, submissions,
    submit: async () => {
      await submit?.({ preventDefault() {} });
      return lastResponse;
    },
  };
}

test('new reset and welcome links use fragments; legacy query compatibility expires naturally and the sunset is bounded', async t => {
  assert.equal(FRAGMENT_LINK_CUTOVER, '2026-12-18T23:59:59.000Z');
  assert.equal(LEGACY_QUERY_LINK_SUNSET, '2026-12-21T23:59:59.000Z');
  assert.equal(Date.parse(LEGACY_QUERY_LINK_SUNSET) - Date.parse(FRAGMENT_LINK_CUTOVER), INVITATION_AND_DECISION_TTL);
  assert.equal(INVITATION_AND_DECISION_TTL, 72 * 60 * 60 * 1000);
  assert.ok(RESET_TTL <= INVITATION_AND_DECISION_TTL);
  const syntheticToken = 'W'.repeat(43);
  const welcomeUrl = passwordResetLink(PUBLIC_URL, syntheticToken, 'it');
  const welcome = welcomeEmail({ setPasswordUrl: welcomeUrl.href, language: 'it' });
  assert.equal(welcomeUrl.search, '');
  assert.equal(fragment(welcomeUrl).get('token'), syntheticToken);
  assert.match(welcome.text, /\/api\/auth\/reset#token=/);
  assert.doesNotMatch(welcome.html, /\/api\/auth\/reset\?token=/);

  const f = await fixture(t);
  const url = await forgot(f, 'it');
  const token = fragment(url).get('token');
  assert.equal(url.search, '');
  assert.equal(fragment(url).get('lang'), 'it');
  assert.match(token, /^[A-Za-z0-9_-]{43}$/);

  // A pre-cutover query URL remains a read-only validation within its TTL.
  const legacy = await f.request(`/api/auth/reset?token=${token}&lang=it`);
  assert.equal(legacy.status, 200);
  assert.ok(!legacy.body.includes(token));
  assert.equal((await f.db.all('SELECT token_hash FROM password_resets')).length, 1);

  await f.db.run("UPDATE password_resets SET expires_at = '2000-01-01T00:00:00.000Z'");
  const expiredGet = await f.request(`/api/auth/reset?token=${token}`);
  const expiredPost = await resetPost(f.request, token);
  assert.equal(expiredGet.status, 410);
  assert.deepStrictEqual({ status: expiredGet.status, body: expiredGet.body }, { status: expiredPost.status, body: expiredPost.body });
  assert.ok(!expiredGet.body.includes(token) && !expiredPost.body.includes(token));
});

test('fragment reset handoff preserves a tab token after invalid passwords and clears it after success or expiry', async t => {
  const f = await fixture(t);
  const url = await forgot(f, 'it');
  const token = fragment(url).get('token');
  const records = [];
  const original = { error: console.error, warn: console.warn, log: console.log };
  console.error = (...args) => records.push(args.join(' '));
  console.warn = (...args) => records.push(args.join(' '));
  console.log = (...args) => records.push(args.join(' '));
  t.after(() => { Object.assign(console, original); });

  // The fragment is a browser concern: the server GET has no query bearer,
  // emits no secret and cannot consume the grant, including on prefetch.
  for (let count = 0; count < 2; count++) {
    const page = await f.request('/api/auth/reset');
    assert.equal(page.status, 200);
    assert.ok(!page.body.includes(token));
    assert.equal(page.headers['cache-control'], 'no-store');
    assert.equal(page.headers['referrer-policy'], 'no-referrer');
    assert.match(page.headers['content-security-policy'], /script-src 'sha256-/);
  }
  assert.equal((await f.db.all('SELECT token_hash FROM password_resets')).length, 1);

  const sessionStorage = new Map();
  const ready = runResetPage(t, f, await f.request('/api/auth/reset'), url.href, sessionStorage);
  assert.deepStrictEqual(ready.replaced, ['/api/auth/reset']);
  assert.equal(sessionStorage.get('sa-reset-token'), token);
  assert.equal(ready.form.elements.token.value, token);
  assert.equal(ready.form.elements.lang.value, 'it');
  ready.form.elements.password.value = 'short';
  ready.form.elements.confirmation.value = 'short';

  const invalid = await ready.submit();
  assert.equal(invalid.status, 400);
  assert.ok(!invalid.body.includes(token));
  assert.equal((await f.db.all('SELECT token_hash FROM password_resets')).length, 1);
  assert.equal(ready.form.hidden, false);
  assert.equal(ready.form.elements.token.value, token);
  assert.equal(ready.form.elements.password.value, 'short');
  assert.equal(ready.form.elements.confirmation.value, 'short');
  assert.equal(ready.submissions[0].get('token'), token);
  assert.equal(sessionStorage.get('sa-reset-token'), token);

  ready.form.elements.password.value = NEW_PASSWORD;
  ready.form.elements.confirmation.value = NEW_PASSWORD;
  const done = await ready.submit();
  assert.equal(done.status, 200);
  assert.ok(!done.body.includes(token));
  assert.equal(ready.form.hidden, true);
  assert.equal(ready.form.elements.token.value, '');
  assert.equal(ready.main.dataset.state, 'done');
  assert.equal(ready.alert.role, 'status');
  assert.equal(sessionStorage.has('sa-reset-token'), false);
  assert.deepStrictEqual(await f.db.all('SELECT token_hash FROM password_resets'), []);

  const used = await f.request(`/api/auth/reset?token=${token}`);
  const unknown = await f.request(`/api/auth/reset?token=${'U'.repeat(43)}`);
  assert.deepStrictEqual({ status: used.status, body: used.body }, { status: unknown.status, body: unknown.body });
  assert.equal(used.status, 410);
  runResetPage(t, f, used, `${PUBLIC_URL}/api/auth/reset?token=${token}`, sessionStorage);
  assert.equal(sessionStorage.has('sa-reset-token'), false);
  assert.ok(records.every(entry => !entry.includes(token)));
});

test('fragment reset retries in the same document when session storage reads and writes throw', async t => {
  const f = await fixture(t);
  const url = await forgot(f);
  const token = fragment(url).get('token');
  const removed = [];
  const sessionStorage = {
    getItem() { throw new Error('Storage unavailable'); },
    setItem() { throw new Error('Storage unavailable'); },
    removeItem(key) { removed.push(key); },
  };
  const ready = runResetPage(t, f, await f.request('/api/auth/reset'), url.href, sessionStorage);
  assert.equal(ready.form.elements.token.value, token);
  ready.form.elements.password.value = NEW_PASSWORD;
  ready.form.elements.confirmation.value = 'Different-new-password!';

  const invalid = await ready.submit();
  assert.equal(invalid.status, 400);
  assert.equal(ready.form.hidden, false);
  assert.equal(ready.main.dataset.state, 'invalid');
  assert.ok(ready.alert.textContent.includes('same password'));
  assert.equal(ready.form.elements.token.value, token);
  assert.equal(ready.form.elements.password.value, NEW_PASSWORD);
  assert.equal(ready.form.elements.confirmation.value, 'Different-new-password!');
  assert.deepEqual(removed, []);
  assert.equal(ready.submissions[0].get('token'), token);
  assert.deepEqual(ready.navigations, []);

  ready.form.elements.confirmation.value = NEW_PASSWORD;
  const done = await ready.submit();
  assert.equal(done.status, 200);
  assert.equal(ready.form.hidden, true);
  assert.equal(ready.form.elements.token.value, '');
  assert.equal(ready.main.dataset.state, 'done');
  assert.deepEqual(removed, ['sa-reset-token']);
  assert.equal(ready.submissions[1].get('token'), token);
  assert.deepEqual(ready.navigations, []);

  const expiredUrl = await forgot(f);
  const expiredToken = fragment(expiredUrl).get('token');
  await f.db.run("UPDATE password_resets SET expires_at = '2000-01-01T00:00:00.000Z'");
  const expired = runResetPage(t, f, await f.request('/api/auth/reset'), expiredUrl.href, sessionStorage);
  expired.form.elements.password.value = NEW_PASSWORD;
  expired.form.elements.confirmation.value = NEW_PASSWORD;
  const gone = await expired.submit();
  assert.equal(gone.status, 410);
  assert.equal(expired.form.hidden, true);
  assert.equal(expired.form.elements.token.value, '');
  assert.equal(expired.main.dataset.state, 'expired');
  assert.ok(expired.alert.textContent.includes('invalid, expired'));
  assert.deepEqual(removed, ['sa-reset-token', 'sa-reset-token']);
  assert.deepEqual(expired.navigations, []);
});

async function waitForActivation(check) {
  const deadline = Date.now() + 5000;
  for (;;) {
    const result = check();
    if (result) return result;
    assert.ok(Date.now() < deadline, 'timed out waiting for activation form or error');
    await new Promise(resolve => setImmediate(resolve));
  }
}

async function runActivationPage(t, f, page, url, {
  sessionStorage = new Map(), ip = '127.0.0.1', expectForm = true,
} = {}) {
  const script = inlineScript(page.body);
  const digest = createHash('sha256').update(script).digest('base64');
  assert.ok(page.headers['content-security-policy'].includes(`'sha256-${digest}'`));
  let currentForm = null, onSubmit, activationResponse, contextReturned = false;
  const button = { disabled: false };
  const fields = {
    _html: '',
    set innerHTML(value) { this._html = value; currentForm = form; },
    get innerHTML() { return this._html; },
    replaceChildren() { this._html = ''; currentForm = null; },
    querySelector: selector => selector === 'form' ? currentForm : null,
  };
  const form = {
    action: '/api/auth/activate', hidden: false,
    querySelector: () => button,
    addEventListener: (_, listener) => { onSubmit = listener; },
  };
  const heading = { textContent: '' };
  const main = {
    dataset: {
      code: page.body.match(/data-code="([^"]*)"/)?.[1] ?? '',
      fragment: page.body.match(/data-fragment="([^"]*)"/)?.[1] ?? '0',
      unavailable: 'Invitation unavailable',
    },
    querySelector: () => heading,
  };
  const alert = {
    textContent: page.body.match(/<p role="alert"[^>]*>([^<]*)<\/p>/)?.[1] ?? '',
    dataset: { fallback: 'Activation unavailable' },
  };
  const bearer = fragment(url).get('token') || url.searchParams.get('token') || sessionStorage.get('sa-invitation-token') || '';
  let cleaned = !url.hash && !url.searchParams.has('token');
  const contextCalls = [], navigations = [];
  runInNewContext(script, {
    document: {
      documentElement: { lang: 'en' },
      querySelector: selector => selector === 'main' ? main : selector === '#activation-fields' ? fields
        : selector === 'form' ? currentForm : alert,
    },
    location: { href: url.href, replace: target => navigations.push(target) },
    history: { replaceState: (_, __, target) => { cleaned = target === '/attiva'; } },
    sessionStorage: storageApi(sessionStorage),
    FormData: function () { return [['password', NEW_PASSWORD], ['confirmation', NEW_PASSWORD]]; },
    DOMParser: class {
      parseFromString(html) {
        return {
          querySelector: selector => selector === '[role="alert"]'
            ? { textContent: html.match(/<p role="alert"[^>]*>([^<]*)<\/p>/)?.[1] ?? '' } : null,
        };
      }
    },
    URL, URLSearchParams,
    fetch: async (path, options) => {
      assert.equal(cleaned, true, 'history is cleaned before any request');
      assert.ok(!path.includes(bearer));
      if (path === '/api/auth/activate/context') {
        contextCalls.push({ path, options });
        const result = await f.request(path, { method: options.method, body: JSON.parse(options.body), ip });
        contextReturned = true;
        return { status: result.status, ok: result.status === 200, json: async () => result.body };
      }
      assert.equal(path, '/api/auth/activate');
      assert.equal(options.redirect, 'manual');
      activationResponse = await f.request(path, {
        method: options.method, rawBody: options.body.toString(), ip,
        headers: { 'content-type': 'application/x-www-form-urlencoded', 'sec-fetch-site': 'same-origin' },
      });
      return {
        type: activationResponse.status === 303 ? 'opaqueredirect' : 'basic', status: activationResponse.status,
        text: async () => activationResponse.body,
      };
    },
  });
  if (main.dataset.fragment === '1') {
    await waitForActivation(() => onSubmit || (alert.textContent && (contextCalls.length === 0 || contextReturned)));
  }
  if (!expectForm) return { activationResponse, sessionStorage, fields, alert, contextCalls, navigations };
  assert.ok(onSubmit, 'validated context installs the form');
  assert.equal(contextCalls.length, 1);
  assert.equal(JSON.parse(contextCalls[0].options.body).token, bearer);
  assert.ok(!contextCalls[0].path.includes('token'));
  assert.doesNotMatch(fields.innerHTML, new RegExp(INVITE_EMAIL));
  assert.ok(!fields.innerHTML.includes(bearer));
  assert.match(fields.innerHTML, new RegExp(`name="notice_version" value="${approvedPrivacyConfig().notice.version}"`));
  await onSubmit({ preventDefault() {} });
  return { activationResponse, sessionStorage, fields, alert, contextCalls, navigations };
}

async function issueInvitation(f, email = INVITE_EMAIL) {
  const login = await f.request('/api/auth/login', {
    method: 'POST', body: { email: ADMIN_EMAIL, password: PASSWORD },
  });
  const cookie = login.headers['set-cookie'].split(';')[0];
  // Emission needs the approved ledger request for this subject email.
  const invited = await f.request('/api/admin/invitations', {
    method: 'POST', cookie, body: { email, locale: 'it', request_id: await approvedRequest(f.db, email, { locale: 'it' }) },
  });
  assert.equal(invited.status, 201);
  const url = mailedUrl(f.mail.at(-1));
  return { id: invited.body.id, url, token: fragment(url).get('token') };
}

const cleanActivationUrl = () => new URL('/attiva', PUBLIC_URL);

test('fragment invitation context validates in a JSON body and activation retains one-time account semantics', async t => {
  const f = await fixture(t);
  const login = await f.request('/api/auth/login', {
    method: 'POST', body: { email: ADMIN_EMAIL, password: PASSWORD },
  });
  const cookie = login.headers['set-cookie'].split(';')[0];
  const invited = await f.request('/api/admin/invitations', {
    method: 'POST', cookie,
    body: { email: INVITE_EMAIL, locale: 'it', request_id: await approvedRequest(f.db, INVITE_EMAIL, { locale: 'it' }) },
  });
  assert.equal(invited.status, 201);
  const url = mailedUrl(f.mail[0]);
  const token = fragment(url).get('token');
  assert.equal(url.search, '');
  assert.match(f.mail[0].text, /\/attiva#token=/);
  assert.doesNotMatch(f.mail[0].html, /\/attiva\?token=/);

  const shell = await f.request('/attiva');
  assert.equal(shell.status, 200);
  assert.doesNotMatch(shell.body, /<form/);
  assert.ok(!shell.body.includes(token) && !shell.body.includes(INVITE_EMAIL));
  assert.equal(shell.headers['cache-control'], 'no-store');
  assert.equal(shell.headers['referrer-policy'], 'no-referrer');
  assert.match(shell.headers['content-security-policy'], /script-src 'sha256-/);
  assert.equal((await f.db.get('SELECT used_at FROM invitations WHERE id = ?', invited.body.id)).used_at, null);

  const browser = await runActivationPage(t, f, shell, url);
  assert.equal(browser.activationResponse.status, 303);
  assert.ok(browser.activationResponse.headers['set-cookie']);
  assert.equal(browser.sessionStorage.has('sa-invitation-token'), false);
  assert.equal((await f.db.all('SELECT id FROM users WHERE lower(email) = ?', INVITE_EMAIL)).length, 1);
  const replay = await f.request('/api/auth/activate', {
    method: 'POST', body: { token, password: NEW_PASSWORD },
  });
  assert.equal(replay.status, 410);
  assert.equal(replay.body.code, 'INVITATION_UNAVAILABLE');
  assert.equal((await f.db.all('SELECT id FROM users WHERE lower(email) = ?', INVITE_EMAIL)).length, 1);
});

test('invitation token survives an unavailable notice on legacy and fragment pages and activates after recovery', async t => {
  const privacyConfig = approvedPrivacyConfig();
  const f = await fixture(t, { privacyConfig });
  const { url, token } = await issueInvitation(f);
  const shell = await f.request('/attiva');
  privacyConfig.notice.state = 'example';
  const legacyUrl = cleanActivationUrl();
  legacyUrl.searchParams.set('token', token);
  const legacyPage = await f.request(`${legacyUrl.pathname}${legacyUrl.search}`);
  assert.equal(legacyPage.status, 503);
  assert.equal(legacyPage.body.includes('data-code="PRIVACY_NOTICE_UNAVAILABLE"'), true);
  const sessionStorage = new Map();
  const legacy = await runActivationPage(t, f, legacyPage, legacyUrl, { sessionStorage, expectForm: false });
  assert.equal(legacy.sessionStorage.get('sa-invitation-token'), token);
  assert.deepEqual(legacy.navigations, []);

  const fragmentPage = await runActivationPage(t, f, shell, url, { sessionStorage, expectForm: false });
  assert.equal(fragmentPage.contextCalls.length, 1);
  assert.ok(fragmentPage.alert.textContent.includes('privacy notice'));
  assert.equal(fragmentPage.sessionStorage.get('sa-invitation-token'), token);
  assert.equal((await f.db.get('SELECT used_at FROM invitations')).used_at, null);

  privacyConfig.notice.state = 'approved';
  const recovered = await runActivationPage(t, f, shell, cleanActivationUrl(), { sessionStorage });
  assert.equal(recovered.activationResponse.status, 303);
  assert.deepEqual(recovered.navigations, ['/']);
  assert.equal(recovered.sessionStorage.has('sa-invitation-token'), false);
  assert.equal((await f.db.all('SELECT id FROM users WHERE lower(email) = ?', INVITE_EMAIL)).length, 1);
});

test('invitation token survives a rate-limited legacy page and activates when limiting no longer applies', async t => {
  const f = await fixture(t);
  const { token } = await issueInvitation(f);
  const legacyUrl = cleanActivationUrl();
  legacyUrl.searchParams.set('token', token);
  for (let attempt = 0; attempt < 10; attempt++) {
    assert.equal((await f.request(`${legacyUrl.pathname}${legacyUrl.search}`)).status, 200);
  }
  const limitedPage = await f.request(`${legacyUrl.pathname}${legacyUrl.search}`);
  assert.equal(limitedPage.status, 429);
  assert.equal(limitedPage.body.includes('data-code="RATE_LIMITED"'), true);
  const sessionStorage = new Map();
  const limited = await runActivationPage(t, f, limitedPage, legacyUrl, { sessionStorage, expectForm: false });
  assert.equal(limited.sessionStorage.get('sa-invitation-token'), token);

  f.resetRateLimits();
  const shell = await f.request('/attiva');
  const recovered = await runActivationPage(t, f, shell, cleanActivationUrl(), { sessionStorage });
  assert.equal(recovered.activationResponse.status, 303);
  assert.equal(recovered.sessionStorage.has('sa-invitation-token'), false);
});

test('invitation context preserves the token when rate limited and the following retry activates', async t => {
  const f = await fixture(t);
  const { url, token } = await issueInvitation(f);
  for (let attempt = 0; attempt < 10; attempt++) {
    const context = await f.request('/api/auth/activate/context', { method: 'POST', body: { token } });
    assert.equal(context.status, 200);
  }
  const shell = await f.request('/attiva');
  const sessionStorage = new Map();
  const limited = await runActivationPage(t, f, shell, url, { sessionStorage, expectForm: false });
  assert.equal(limited.contextCalls.length, 1);
  assert.ok(limited.alert.textContent.includes('Too many attempts'));
  assert.equal(limited.sessionStorage.get('sa-invitation-token'), token);
  assert.equal((await f.db.get('SELECT used_at FROM invitations')).used_at, null);

  f.resetRateLimits();
  const recovered = await runActivationPage(t, f, shell, cleanActivationUrl(), { sessionStorage });
  assert.equal(recovered.activationResponse.status, 303);
  assert.equal(recovered.sessionStorage.has('sa-invitation-token'), false);
});

test('terminal invitation states clear legacy and fragment tokens', async t => {
  const f = await fixture(t);
  const invalidToken = 'U'.repeat(43);
  const legacyUrl = cleanActivationUrl();
  legacyUrl.searchParams.set('token', invalidToken);
  const invalidPage = await f.request(`${legacyUrl.pathname}${legacyUrl.search}`);
  assert.equal(invalidPage.status, 410);
  const legacyStorage = new Map([['sa-invitation-token', invalidToken]]);
  await runActivationPage(t, f, invalidPage, legacyUrl, { sessionStorage: legacyStorage, expectForm: false });
  assert.equal(legacyStorage.has('sa-invitation-token'), false);

  const invalidFragmentUrl = cleanActivationUrl();
  invalidFragmentUrl.hash = new URLSearchParams({ token: invalidToken }).toString();
  const shell = await f.request('/attiva');
  const fragmentStorage = new Map();
  await runActivationPage(t, f, shell, invalidFragmentUrl, { sessionStorage: fragmentStorage, expectForm: false });
  assert.equal(fragmentStorage.has('sa-invitation-token'), false);
});
