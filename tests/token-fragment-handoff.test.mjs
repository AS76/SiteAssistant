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

const PUBLIC_URL = 'https://app.example.invalid';
const PASSWORD = 'Synthetic-old-password!';
const NEW_PASSWORD = 'Synthetic-new-password!';
const RESET_EMAIL = 'reset@example.invalid';
const INVITE_EMAIL = 'invitee@example.invalid';
const ADMIN_EMAIL = 'administrator@example.invalid';

async function fixture(t) {
  const opened = await openTestDb();
  t.after(opened.close);
  const previous = {};
  for (const [key, value] of Object.entries({ INVITATIONS_OPEN: '1', ACCESS_REQUESTS_OPEN: '1' })) {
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
  const request = requestListener(createServer(db, {
    mailer: async message => { mail.push(message); }, publicUrl: PUBLIC_URL,
    privacyConfig: approvedPrivacyConfig(),
  }));
  return { db, mail, request };
}

const mailedUrl = message => new URL(message.text.match(/https:\/\/\S+/)[0]);
const fragment = url => new URLSearchParams(url.hash.slice(1));
const storageApi = storage => ({
  getItem: key => storage.get(key) ?? null,
  setItem: (key, value) => storage.set(key, String(value)),
  removeItem: key => storage.delete(key),
});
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

function runResetPage(t, page, href, sessionStorage) {
  const script = page.body.match(/<script>([\s\S]+)<\/script>/)?.[1];
  assert.ok(script);
  const digest = createHash('sha256').update(script).digest('base64');
  assert.match(page.headers['content-security-policy'], new RegExp(`script-src 'sha256-${digest.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}'`));
  const hasForm = page.body.includes('<form');
  const button = { textContent: '' };
  let submit;
  const form = hasForm ? {
    elements: { token: { value: '' }, lang: { value: '' } },
    hidden: false,
    querySelector: () => button,
    addEventListener: (_, listener) => { submit = listener; },
  } : null;
  const nodes = new Map(['#reset-title', '#reset-password-label', '#reset-confirmation-label', '#password-rule']
    .map(selector => [selector, { textContent: '' }]));
  const alert = { textContent: '' };
  const main = {
    dataset: {
      state: page.body.match(/data-state="([^"]+)"/)[1],
      expired: 'This link is invalid, expired or has already been used.',
    },
  };
  const replaced = [];
  runInNewContext(script, {
    document: {
      documentElement: { lang: 'en' },
      querySelector: selector => selector === 'main' ? main : selector === 'form' ? form
        : selector === '#reset-message' ? alert : nodes.get(selector),
    },
    location: { href },
    history: { replaceState: (_, __, target) => replaced.push(target) },
    sessionStorage: storageApi(sessionStorage),
    URL, URLSearchParams,
  });
  return { form, alert, main, replaced, submit: () => submit?.() };
}

test('new reset and welcome links use fragments; legacy query compatibility expires naturally and the sunset is bounded', async t => {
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
  const ready = runResetPage(t, await f.request('/api/auth/reset'), url.href, sessionStorage);
  assert.deepStrictEqual(ready.replaced, ['/api/auth/reset']);
  assert.equal(sessionStorage.get('sa-reset-token'), token);
  assert.equal(ready.form.elements.token.value, token);
  assert.equal(ready.form.elements.lang.value, 'it');
  ready.submit();
  assert.equal(ready.form.elements.token.value, token);

  const invalid = await resetPost(f.request, token, 'short', 'short', 'it');
  assert.equal(invalid.status, 400);
  assert.ok(!invalid.body.includes(token));
  assert.equal((await f.db.all('SELECT token_hash FROM password_resets')).length, 1);
  const retry = runResetPage(t, invalid, `${PUBLIC_URL}/api/auth/reset`, sessionStorage);
  assert.equal(retry.form.elements.token.value, token);
  assert.equal(sessionStorage.get('sa-reset-token'), token);

  const done = await resetPost(f.request, retry.form.elements.token.value);
  assert.equal(done.status, 200);
  assert.ok(!done.body.includes(token));
  runResetPage(t, done, `${PUBLIC_URL}/api/auth/reset`, sessionStorage);
  assert.equal(sessionStorage.has('sa-reset-token'), false);
  assert.deepStrictEqual(await f.db.all('SELECT token_hash FROM password_resets'), []);

  const used = await f.request(`/api/auth/reset?token=${token}`);
  const unknown = await f.request(`/api/auth/reset?token=${'U'.repeat(43)}`);
  assert.deepStrictEqual({ status: used.status, body: used.body }, { status: unknown.status, body: unknown.body });
  assert.equal(used.status, 410);
  runResetPage(t, used, `${PUBLIC_URL}/api/auth/reset?token=${token}`, sessionStorage);
  assert.equal(sessionStorage.has('sa-reset-token'), false);
  assert.ok(records.every(entry => !entry.includes(token)));
});

async function runActivationPage(t, f, page, url) {
  const script = page.body.match(/<script>([\s\S]+)<\/script>/)[1];
  const digest = createHash('sha256').update(script).digest('base64');
  assert.ok(page.headers['content-security-policy'].includes(`'sha256-${digest}'`));
  let currentForm = null, onSubmit, activationResponse;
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
    dataset: { code: '', fragment: '1', unavailable: 'Invitation unavailable' },
    querySelector: () => heading,
  };
  const alert = { textContent: '', dataset: { fallback: 'Activation unavailable' } };
  const sessionStorage = new Map();
  let cleaned = false;
  const contextCalls = [];
  runInNewContext(script, {
    document: {
      documentElement: { lang: 'en' },
      querySelector: selector => selector === 'main' ? main : selector === '#activation-fields' ? fields
        : selector === 'form' ? currentForm : alert,
    },
    location: { href: url.href, replace: () => { throw new Error('unexpected navigation'); } },
    history: { replaceState: (_, __, target) => { cleaned = target === '/attiva'; } },
    sessionStorage: storageApi(sessionStorage),
    FormData: function () { return [['password', NEW_PASSWORD], ['confirmation', NEW_PASSWORD]]; },
    URL, URLSearchParams,
    fetch: async (path, options) => {
      assert.equal(cleaned, true, 'history is cleaned before any request');
      assert.ok(!path.includes(fragment(url).get('token')));
      if (path === '/api/auth/activate/context') {
        contextCalls.push({ path, options });
        const result = await f.request(path, { method: options.method, body: JSON.parse(options.body) });
        return { status: result.status, ok: result.status === 200, json: async () => result.body };
      }
      assert.equal(path, '/api/auth/activate');
      assert.equal(options.redirect, 'manual');
      activationResponse = await f.request(path, {
        method: options.method, rawBody: options.body.toString(),
        headers: { 'content-type': 'application/x-www-form-urlencoded', 'sec-fetch-site': 'same-origin' },
      });
      return { type: activationResponse.status === 303 ? 'opaqueredirect' : 'basic', status: activationResponse.status };
    },
  });
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(onSubmit, 'validated context installs the form');
  assert.equal(contextCalls.length, 1);
  assert.equal(JSON.parse(contextCalls[0].options.body).token, fragment(url).get('token'));
  assert.ok(!contextCalls[0].path.includes('token'));
  assert.doesNotMatch(fields.innerHTML, new RegExp(INVITE_EMAIL));
  assert.ok(!fields.innerHTML.includes(fragment(url).get('token')));
  assert.match(fields.innerHTML, new RegExp(`name="notice_version" value="${approvedPrivacyConfig().notice.version}"`));
  await onSubmit({ preventDefault() {} });
  return { activationResponse, sessionStorage, fields };
}

test('fragment invitation context validates in a JSON body and activation retains one-time account semantics', async t => {
  const f = await fixture(t);
  const login = await f.request('/api/auth/login', {
    method: 'POST', body: { email: ADMIN_EMAIL, password: PASSWORD },
  });
  const cookie = login.headers['set-cookie'].split(';')[0];
  const invited = await f.request('/api/admin/invitations', {
    method: 'POST', cookie, body: { email: INVITE_EMAIL, locale: 'it' },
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
