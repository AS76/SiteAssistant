import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createContext, runInContext } from 'node:vm';
import { createApi } from '../app/api.mjs';
import { messages } from '../app/i18n.mjs';

const source = await readFile(new URL('../app/app.mjs', import.meta.url), 'utf8');
const styles = await readFile(new URL('../app/styles.css', import.meta.url), 'utf8');
const worker = await readFile(new URL('../app/sw.js', import.meta.url), 'utf8');

function section(start, end) {
  const from = source.indexOf(start);
  const to = source.indexOf(end, from);
  assert.ok(from >= 0 && to > from, start);
  return source.slice(from, to);
}

const sessionBlock = section('const accountSessionsState = {', '// The activation gate shown to the site owner');
const sessionSource = [
  section('const esc =', 'let session ='),
  section('const timeLabel =', 'function timeZoneForSite('),
  sessionBlock,
].join('\n');
const commandHandlerSource = section("document.addEventListener('click', event => {", 'async function submitPrivacyReack(');
const errorMapSource = section('const errorKeys =', 'function clearSession(');
const settingsSource = [
  section('const esc =', 'let session ='),
  section('const button =', 'function toast('),
  section('const role =', 'const currentModules ='),
  section('function timeZoneForSite(', 'function operationalDay('),
  section('const formActions =', 'function formError('),
  section('function siteJurisdictionLabel(', 'async function showImportForm()'),
  'showSettingsForm();',
].join('\n');

// A tiny, dependency-free DOM just large enough for the production session
// section: parsing markup, descendant selectors, attributes/dataset, innerHTML
// replacement/restoration, removal, connectivity and focus tracking.
const VOID_TAGS = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr']);

function decodeEntities(text) {
  return text.replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos|nbsp);/g, (match, name) => {
    if (name === 'amp') return '&';
    if (name === 'lt') return '<';
    if (name === 'gt') return '>';
    if (name === 'quot') return '"';
    if (name === 'apos') return "'";
    if (name === 'nbsp') return '\u00a0';
    if (name.startsWith('#x')) return String.fromCodePoint(Number.parseInt(name.slice(2), 16));
    if (name.startsWith('#')) return String.fromCodePoint(Number.parseInt(name.slice(1), 10));
    return match;
  });
}

function escapeText(text) {
  return String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function escapeAttribute(text) {
  return String(text).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

class FakeText {
  constructor(data, ownerDocument) {
    this.nodeType = 3;
    this.data = data;
    this.parentNode = null;
    this.ownerDocument = ownerDocument;
  }
  get textContent() { return this.data; }
  set textContent(value) { this.data = String(value); }
}

class FakeElement {
  constructor(tagName, attrs, ownerDocument) {
    this.nodeType = 1;
    this.tagName = tagName;
    this.attrs = attrs ?? new Map();
    this.children = [];
    this.parentNode = null;
    this.ownerDocument = ownerDocument;
  }
  get parentElement() { return this.parentNode?.nodeType === 1 ? this.parentNode : null; }
  get isConnected() {
    let node = this;
    while (node) {
      if (node === this.ownerDocument?.root) return true;
      node = node.parentNode;
    }
    return false;
  }
  getAttribute(name) { const key = name.toLowerCase(); return this.attrs.has(key) ? this.attrs.get(key) : null; }
  hasAttribute(name) { return this.attrs.has(name.toLowerCase()); }
  setAttribute(name, value) { this.attrs.set(name.toLowerCase(), String(value)); }
  removeAttribute(name) { this.attrs.delete(name.toLowerCase()); }
  get id() { return this.getAttribute('id') ?? ''; }
  get className() { return this.getAttribute('class') ?? ''; }
  get classList() {
    const element = this;
    const classes = () => element.className.split(/\s+/).filter(Boolean);
    const write = list => element.setAttribute('class', list.join(' '));
    return {
      contains: name => classes().includes(name),
      add: (...names) => write([...new Set([...classes(), ...names])]),
      remove: (...names) => write(classes().filter(name => !names.includes(name))),
      toggle: (name, force) => {
        const present = classes().includes(name);
        const next = force === undefined ? !present : Boolean(force);
        if (next && !present) write([...classes(), name]);
        if (!next && present) write(classes().filter(value => value !== name));
        return next;
      },
    };
  }
  get dataset() {
    const element = this;
    return new Proxy({}, {
      get(_, property) {
        if (typeof property !== 'string') return undefined;
        const attr = 'data-' + property.replace(/[A-Z]/g, letter => '-' + letter.toLowerCase());
        return element.attrs.has(attr) ? element.attrs.get(attr) : undefined;
      },
      set(_, property, value) {
        const attr = 'data-' + String(property).replace(/[A-Z]/g, letter => '-' + letter.toLowerCase());
        element.setAttribute(attr, String(value));
        return true;
      },
    });
  }
  get disabled() { return this.hasAttribute('disabled'); }
  set disabled(value) { if (value) this.setAttribute('disabled', ''); else this.removeAttribute('disabled'); }
  get hidden() { return this.hasAttribute('hidden'); }
  set hidden(value) { if (value) this.setAttribute('hidden', ''); else this.removeAttribute('hidden'); }
  get textContent() { return this.children.map(child => child.textContent).join(''); }
  set textContent(value) {
    for (const child of this.children) child.parentNode = null;
    this.children = [];
    if (value !== '' && value != null) {
      const node = new FakeText(String(value), this.ownerDocument);
      node.parentNode = this;
      this.children.push(node);
    }
  }
  get innerHTML() { return this.children.map(serializeNode).join(''); }
  set innerHTML(value) {
    for (const child of this.children) child.parentNode = null;
    this.children = [];
    parseFragment(String(value ?? ''), this.ownerDocument, this);
  }
  insertAdjacentHTML(position, html) {
    if (position !== 'beforeend') throw new Error(`Unsupported insertAdjacentHTML position: ${position}`);
    parseFragment(String(html), this.ownerDocument, this);
  }
  remove() {
    if (!this.parentNode) return;
    const siblings = this.parentNode.children;
    const index = siblings.indexOf(this);
    if (index >= 0) siblings.splice(index, 1);
    this.parentNode = null;
  }
  focus() {
    if (this.ownerDocument) this.ownerDocument.activeElement = this;
  }
  closest(selector) {
    let node = this;
    while (node?.nodeType === 1) {
      if (matchesSelector(node, selector)) return node;
      node = node.parentElement;
    }
    return null;
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null; }
  querySelectorAll(selector) {
    const result = [];
    const visit = node => {
      for (const child of node.children) {
        if (child.nodeType !== 1) continue;
        if (matchesSelector(child, selector)) result.push(child);
        visit(child);
      }
    };
    visit(this);
    return result;
  }
}

function serializeNode(node) {
  if (node.nodeType === 3) return escapeText(node.data);
  const attrs = [...node.attrs].map(([name, value]) => value === '' ? ` ${name}` : ` ${name}="${escapeAttribute(value)}"`).join('');
  if (VOID_TAGS.has(node.tagName)) return `<${node.tagName}${attrs}>`;
  return `<${node.tagName}${attrs}>${node.children.map(serializeNode).join('')}</${node.tagName}>`;
}

function parseAttributes(raw) {
  const attrs = new Map();
  const re = /([^\s=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g;
  let match;
  while ((match = re.exec(raw))) {
    const name = match[1].toLowerCase();
    const value = match[2] ?? match[3] ?? match[4] ?? '';
    attrs.set(name, decodeEntities(value));
  }
  return attrs;
}

function parseFragment(html, document, parent) {
  const stack = [parent];
  const append = node => {
    const current = stack[stack.length - 1];
    node.parentNode = current;
    current.children.push(node);
  };
  const re = /<!--[\s\S]*?-->|<\/([a-zA-Z][\w:-]*)\s*>|<([a-zA-Z][\w:-]*)((?:\s+[^<>]*?)?)(\/?)>|([^<]+)/g;
  let match;
  while ((match = re.exec(html))) {
    if (match[1]) {
      const tag = match[1].toLowerCase();
      let index = stack.length - 1;
      while (index > 0 && stack[index].tagName !== tag) index--;
      if (index > 0) stack.length = index;
    } else if (match[2]) {
      const tag = match[2].toLowerCase();
      const element = new FakeElement(tag, parseAttributes(match[3] ?? ''), document);
      append(element);
      if (!VOID_TAGS.has(tag) && match[4] !== '/') stack.push(element);
    } else if (match[5]) {
      append(new FakeText(decodeEntities(match[5]), document));
    }
  }
}

function matchesCompound(element, compound) {
  const tokenRe = /([#.]?[a-zA-Z0-9_-]+|\[[^\]]+\])/g;
  let match;
  let consumed = 0;
  while ((match = tokenRe.exec(compound))) {
    if (match.index !== consumed) return false;
    consumed = tokenRe.lastIndex;
    const token = match[1];
    if (token.startsWith('#')) {
      if (element.id !== token.slice(1)) return false;
    } else if (token.startsWith('.')) {
      if (!element.className.split(/\s+/).includes(token.slice(1))) return false;
    } else if (token.startsWith('[')) {
      const attr = /^\[\s*([^\s=\]]+)\s*(?:=\s*(?:"([^"]*)"|'([^']*)'|([^\]]*?)))?\s*\]$/.exec(token);
      if (!attr) return false;
      const name = attr[1].toLowerCase();
      if (!element.attrs.has(name)) return false;
      const expected = attr[2] ?? attr[3] ?? attr[4];
      if (expected !== undefined && element.attrs.get(name) !== expected) return false;
    } else if (element.tagName !== token.toLowerCase()) {
      return false;
    }
  }
  return consumed === compound.length;
}

function matchesSelector(element, selector) {
  if (!element || element.nodeType !== 1) return false;
  return selector.split(',').some(group => {
    const parts = group.trim().split(/\s+/).filter(Boolean);
    const matches = (node, index) => {
      if (!node || node.nodeType !== 1 || !matchesCompound(node, parts[index])) return false;
      if (index === 0) return true;
      let ancestor = node.parentElement;
      while (ancestor) {
        if (matches(ancestor, index - 1)) return true;
        ancestor = ancestor.parentElement;
      }
      return false;
    };
    return matches(element, parts.length - 1);
  });
}

function createDocument() {
  const document = { nodeType: 9, activeElement: null, root: null, listeners: {} };
  document.createElement = tag => new FakeElement(String(tag).toLowerCase(), new Map(), document);
  document.querySelector = selector => document.root?.querySelector(selector) ?? null;
  document.querySelectorAll = selector => document.root?.querySelectorAll(selector) ?? [];
  document.addEventListener = (type, handler) => { document.listeners[type] = handler; };
  document.removeEventListener = type => { delete document.listeners[type]; };
  document.root = new FakeElement('body', new Map(), document);
  document.body = document.root;
  return document;
}

function deferred() {
  let resolve, reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

function apiError(code, status, message = 'Synthetic raw server detail') {
  return Object.assign(new Error(message), { code, status });
}

const CURRENT_ID = '11111111-1111-4111-8111-111111111111';
const PASSKEY_ID = '22222222-2222-4222-8222-222222222222';
const SESSION_ID = '33333333-3333-4333-8333-333333333333';
const CREATED = '2026-12-18T09:30:00.000Z';
const EXPIRES = '2026-12-25T09:30:00.000Z';
const HOSTILE_AGENT = 'Synthetic <img src=x onerror="alert(1)"> Agent';

function sessionRow(overrides = {}) {
  return {
    id: CURRENT_ID, current: true, method: 'password',
    created_at: CREATED, expires_at: EXPIRES,
    user_agent_short: 'Synthetic Browser Hint', ip_prefix: '203.0.113.0',
    ...overrides,
  };
}

function sampleSessions() {
  return [
    sessionRow(),
    sessionRow({
      id: PASSKEY_ID, current: false, method: 'passkey',
      created_at: '2026-12-17T08:00:00.000Z', expires_at: '2026-12-24T08:00:00.000Z',
      user_agent_short: HOSTILE_AGENT, ip_prefix: '198.51.100.0',
    }),
    sessionRow({
      id: SESSION_ID, current: false, method: 'session',
      created_at: '2026-12-16T07:00:00.000Z', expires_at: '2026-12-23T07:00:00.000Z',
      user_agent_short: '', ip_prefix: '',
    }),
  ];
}

function createSessionUi({
  language = 'en', offline = false, session, listSessions, revokeSession,
} = {}) {
  const document = createDocument();
  const misses = [];
  const guardCalls = [];
  const pendingOps = [];
  const guard = name => (...args) => { guardCalls.push([name, ...args]); return 0; };
  const context = createContext({
    language,
    offline,
    navigator: { onLine: !offline },
    document,
    session: session ?? { user: { id: 'synthetic-user', name: 'Synthetic <Owner> & Crew', email: 'owner@example.invalid' } },
    modalVersion: 1,
    t(key) {
      if (Object.hasOwn(messages[language], key)) return messages[language][key];
      misses.push(key);
      return key;
    },
    api: {
      listSessions: listSessions ?? (async () => ({ sessions: [], total: 0, has_more: false })),
      revokeSession: revokeSession ?? (async id => ({ id, revoked_at: '2026-12-18T10:00:00.000Z' })),
    },
    clearSession: guard('clearSession'),
    purgeScope: guard('purgeScope'),
    discard: guard('discard'),
    discardScope: guard('discardScope'),
    quarantine: guard('quarantine'),
    lease: guard('lease'),
    syncQueue: guard('syncQueue'),
    pendingOps,
    confirm: () => { guardCalls.push(['confirm']); return true; },
  });
  runInContext(sessionSource, context);
  // The real delegated click handler also constructs unrelated commands:
  // stub only the absent production function names it references.
  for (const [, name] of source.matchAll(/(?:async )?function (\w+)\(/g)) {
    if (!(name in context)) context[name] = () => {};
  }
  runInContext(commandHandlerSource, context);
  return { context, document, listeners: document.listeners, misses, guardCalls, pendingOps };
}

function mountSession(ui, { online = true, markup } = {}) {
  ui.context.offline = !online;
  ui.context.navigator.onLine = online;
  if (markup === undefined) {
    ui.document.root.innerHTML = runInContext('accountSessionsMarkup()', ui.context);
  } else {
    ui.document.root.innerHTML = markup;
  }
  return ui.document.querySelector('#account-sessions-section');
}

function reopenSessionSettings(ui) {
  ui.context.modalVersion += 1; // closeModal()
  ui.document.root.innerHTML = '';
  ui.context.modalVersion += 1; // showModal()
  return mountSession(ui);
}

async function flush() {
  await new Promise(resolve => setImmediate(resolve));
}

async function settle() {
  for (let turn = 0; turn < 6; turn += 1) await flush();
}

function click(ui, element) {
  assert.ok(element, 'element to click');
  const handler = ui.listeners.click;
  assert.equal(typeof handler, 'function', 'delegated command click handler');
  handler({ target: element, preventDefault() {} });
}

function elementDescendants(node) {
  const result = [];
  for (const child of node.children ?? []) {
    if (child.nodeType !== 1) continue;
    result.push(child, ...elementDescendants(child));
  }
  return result;
}

test('createApi lists own sessions, revokes by encoded id and keeps the global 401 callback', async () => {
  const calls = [];
  let unauthorized = 0;
  const api = createApi({
    baseUrl: 'https://example.invalid',
    onUnauthorized: () => unauthorized++,
    fetchImpl: async (url, options = {}) => {
      calls.push({ url, ...options });
      if (url === 'https://example.invalid/api/auth/sessions') {
        return Response.json({ sessions: [{ id: CURRENT_ID, current: true }], total: 1, has_more: false });
      }
      if (url.endsWith(`/api/auth/sessions/${PASSKEY_ID}`)) {
        return Response.json({ id: PASSKEY_ID, revoked_at: '2026-12-18T10:00:00.000Z' });
      }
      return Response.json({ error: 'Synthetic failure', code: 'AUTH_REQUIRED' }, { status: 401 });
    },
  });
  const listed = await api.listSessions();
  assert.deepEqual(listed, { sessions: [{ id: CURRENT_ID, current: true }], total: 1, has_more: false });
  const revoked = await api.revokeSession(PASSKEY_ID);
  assert.equal(revoked.id, PASSKEY_ID);
  assert.equal(unauthorized, 0);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].url, 'https://example.invalid/api/auth/sessions');
  assert.equal(calls[0].method, undefined);
  assert.equal(calls[0].body, undefined);
  assert.equal(calls[0].credentials, 'include');
  assert.equal(calls[1].url, `https://example.invalid/api/auth/sessions/${PASSKEY_ID}`);
  assert.equal(calls[1].method, 'DELETE');
  assert.equal(calls[1].body, undefined);
  assert.equal(calls[1].credentials, 'include');

  const encoded = [];
  const encodedApi = createApi({
    baseUrl: 'https://example.invalid',
    fetchImpl: async (url, options = {}) => { encoded.push({ url, method: options.method }); return Response.json({ id: 'synthetic / id', revoked_at: '2026-12-18T10:00:00.000Z' }); },
  });
  await encodedApi.revokeSession('synthetic / id');
  assert.deepEqual(encoded, [{ url: 'https://example.invalid/api/auth/sessions/synthetic%20%2F%20id', method: 'DELETE' }]);

  let rejected = 0;
  const failing = createApi({
    baseUrl: 'https://example.invalid',
    onUnauthorized: () => rejected++,
    fetchImpl: async () => Response.json({ error: 'Synthetic failure', code: 'AUTH_REQUIRED' }, { status: 401 }),
  });
  await assert.rejects(failing.listSessions(), error => error.status === 401 && error.code === 'AUTH_REQUIRED');
  await assert.rejects(failing.revokeSession(PASSKEY_ID), error => error.status === 401 && error.code === 'AUTH_REQUIRED');
  assert.equal(rejected, 2);
});

const sessionKeys = [
  'sessionsHeading', 'sessionsHint', 'sessionsRefresh', 'sessionsRefreshing', 'sessionsLoading',
  'sessionsRetry', 'sessionsLoadError', 'sessionsEmpty', 'sessionsNoOthers', 'sessionsCapped',
  'sessionsCurrent', 'sessionSignedIn', 'sessionExpires', 'sessionBrowserHint', 'sessionNetworkHint',
  'sessionMethodPassword', 'sessionMethodPasskey', 'sessionMethodGeneric', 'sessionsRevoke',
  'sessionsRevokeAria', 'sessionsConfirmTitle', 'sessionsConfirmExplain', 'sessionsKeep',
  'sessionsConfirmRevoke', 'sessionsRevoking', 'sessionsRevoked', 'sessionsRevokeFailed',
  'sessionsGone', 'sessionsGoneError', 'sessionsOffline', 'sessionsOnlineReady', 'sessionsUnavailable',
  'sessionCurrentLogoutRequired',
];

test('session labels exist in IT and EN and describe approximate, online-only, non-destructive revocation', () => {
  for (const key of sessionKeys) {
    for (const language of ['it', 'en']) {
      assert.equal(typeof messages[language][key], 'string', `${language}.${key}`);
      assert.ok(messages[language][key].trim().length > 0, `${language}.${key} is empty`);
    }
  }
  for (const match of sessionBlock.matchAll(/t\('([^']+)'\)/g)) {
    const key = match[1];
    for (const language of ['it', 'en']) assert.ok(Object.hasOwn(messages[language], key), `${language}.${key}`);
  }
  const used = [
    ...messages.it.sessionsHint, messages.it.sessionsConfirmExplain, messages.it.sessionsRevokeFailed,
    messages.it.sessionsOffline, messages.it.sessionsUnavailable, messages.it.sessionBrowserHint,
    messages.it.sessionNetworkHint, ...messages.en.sessionsHint, messages.en.sessionsConfirmExplain,
    messages.en.sessionsRevokeFailed, messages.en.sessionsOffline, messages.en.sessionsUnavailable,
    messages.en.sessionBrowserHint, messages.en.sessionNetworkHint,
  ].join(' ');
  assert.doesNotMatch(used, /last activity|last seen|last access|ultima attività|ultimo accesso/i);
  assert.match(messages.it.sessionsHint, /indicativ/i);
  assert.match(messages.it.sessionsHint, /non identificano/i);
  assert.match(messages.en.sessionsHint, /approximate/i);
  assert.match(messages.en.sessionsHint, /do not reliably identify/i);
  assert.match(messages.it.sessionsConfirmExplain, /dati offline/i);
  assert.match(messages.it.sessionsConfirmExplain, /non vengono eliminati/i);
  assert.match(messages.en.sessionsConfirmExplain, /offline data/i);
  assert.match(messages.en.sessionsConfirmExplain, /not deleted/i);
  assert.match(messages.it.sessionsRevokeFailed, /ancora attiva/i);
  assert.match(messages.en.sessionsRevokeFailed, /may still be active/i);
  assert.match(messages.it.sessionsOffline, /solo online/i);
  assert.match(messages.it.sessionsOffline, /non sono stati modificati/i);
  assert.match(messages.en.sessionsOffline, /can only be viewed and revoked online/i);
  assert.match(messages.en.sessionsOffline, /Offline data on this device is unchanged/i);
  assert.match(messages.it.sessionsOffline, /dati offline/i);
  assert.match(messages.en.sessionsOffline, /Offline data/i);
  assert.match(messages.it.sessionsUnavailable, /demo condivisi/i);
  assert.match(messages.en.sessionsUnavailable, /shared demo/i);
  assert.notEqual(messages.it.sessionsGone, messages.it.sessionsRevoked);
  assert.notEqual(messages.en.sessionsGone, messages.en.sessionsRevoked);
  assert.notEqual(messages.it.sessionsHeading, messages.en.sessionsHeading);
});

test('error message mapping localises own-session errors without exposing raw server text', () => {
  for (const language of ['it', 'en']) {
    const labels = messages[language];
    const misses = [];
    const context = createContext({
      language,
      messages,
      wbsPlaceErrorKeys: {},
      t(key) {
        if (Object.hasOwn(labels, key)) return labels[key];
        misses.push(key);
        return key;
      },
    });
    runInContext(errorMapSource, context);
    const map = (error) => {
      context.error = error;
      return runInContext('errorMessage(error)', context);
    };
    assert.equal(map(apiError('SESSION_NOT_FOUND', 404)), labels.sessionsGoneError);
    assert.equal(map(apiError('SESSION_CURRENT_LOGOUT_REQUIRED', 409)), labels.sessionCurrentLogoutRequired);
    assert.equal(map(apiError('SHARED_DEMO_SESSIONS', 403)), labels.sessionsUnavailable);
    assert.equal(map(apiError('SOMETHING_UNEXPECTED', 500, 'Synthetic raw <secret>')), labels.apiError);
    assert.equal(map(apiError('AUTH_REQUIRED', 401, 'Synthetic raw <secret>')), labels.authRequired);
    assert.deepEqual(misses, []);
  }
});

function renderSettings(language, session, { offline = false, api } = {}) {
  const labels = messages[language];
  const misses = [];
  const document = createDocument();
  let html = '';
  const context = createContext({
    session, siteId: 'owner-site', language, offline, navigator: { onLine: !offline },
    prefs: { currency: 'CHF', separators: 'auto' },
    state: { jurisdictions: [{ code: 'IT', label_it: 'Italia', label_en: 'Italy' }] },
    currentSite: () => ({
      id: 'owner-site', name: 'Synthetic site', jurisdiction: 'IT', jurisdiction_declared: true,
      content_language: 'it', time_zone: 'Europe/London', day_cutoff_time: '06:30',
      assistant_enabled: false, assistant_timeout_ms: 15000, certification_reminder_days: 5,
    }),
    document,
    t(key) {
      if (Object.hasOwn(labels, key)) return labels[key];
      misses.push(key);
      return key;
    },
    showModal(title, content) {
      assert.equal(title, labels.settingsTitle);
      html = content;
      document.root.innerHTML = content;
    },
    renderNoticeStates: () => {},
    loadNoticeProbe: async () => {},
    loadAssistantAuthorization: async () => {},
    contactHref: () => '/privacy?lang=it',
    moduleVisible: () => true,
    legalLinksHtml: () => '<nav class="settings-legal-links"></nav>',
    ...(api ? { api, $: selector => document.querySelector(selector) } : {}),
  });
  runInContext(settingsSource, context);
  return { html, misses, document, context };
}

for (const language of ['it', 'en']) {
  test(`${language}: Settings places the online own-session section after account actions`, () => {
    const labels = messages[language];
    const { html, misses, document } = renderSettings(language, { user: { id: 'synthetic-user', name: 'Synthetic Owner', email: 'owner@example.invalid' }, roles: [{ site_id: 'owner-site', role: 'owner' }] });
    assert.deepEqual(misses, []);
    const account = html.match(/^<section class="account-summary"[^>]*>([\s\S]*?)<\/section>\s*<form id="site-settings-form"/);
    assert.ok(account, 'account summary with site settings');
    const summary = account[1];
    const actions = summary.indexOf('class="account-actions"');
    const sessions = summary.indexOf('id="account-sessions-section"');
    assert.ok(actions >= 0 && sessions > actions, 'session section follows account actions');
    for (const fragment of [
      '<section class="account-sessions" id="account-sessions-section" aria-labelledby="sessions-heading">',
      `id="sessions-heading"`, labels.sessionsHeading, labels.sessionsHint, labels.sessionsLoading,
      `data-command="sessions-refresh"`, labels.sessionsRefresh, 'role="status"', 'aria-live="polite"',
      'role="alert"', 'hidden',
    ]) assert.ok(summary.includes(fragment), fragment);
    assert.doesNotMatch(summary, /<table\b/i);
    const section = document.querySelector('#account-sessions-section');
    assert.ok(section);
    assert.equal(section.querySelector('[data-command="sessions-refresh"]').disabled, false);
    assert.ok(section.querySelector('.account-sessions-loading'));
  });

  test(`${language}: offline Settings shows the online-only notice and disables controls`, () => {
    const labels = messages[language];
    const { html, misses, document } = renderSettings(language,
      { user: { id: 'synthetic-user', name: 'Synthetic Owner', email: 'owner@example.invalid' }, roles: [{ site_id: 'owner-site', role: 'owner' }] },
      { offline: true });
    assert.deepEqual(misses, []);
    assert.ok(html.includes(labels.sessionsOffline));
    assert.ok(!html.includes(labels.sessionsLoading));
    const section = document.querySelector('#account-sessions-section');
    assert.equal(section.querySelector('[data-command="sessions-refresh"]').disabled, true);
    assert.ok(section.querySelector('.account-sessions-offline'));
  });
}

test('Settings without a session has no own-session section', () => {
  const { html, misses } = renderSettings('en', null);
  assert.deepEqual(misses, []);
  assert.doesNotMatch(html, /account-sessions|account-summary/);
});

async function loadUi(language, data, options = {}) {
  const ui = createSessionUi({ language, listSessions: async () => data, ...options });
  mountSession(ui);
  const loaded = await runInContext('loadAccountSessions()', ui.context);
  assert.equal(loaded, true);
  assert.deepEqual(ui.misses, []);
  return ui;
}

async function startDeferredRevokeAndReopen(ui) {
  const previousSection = ui.document.querySelector('#account-sessions-section');
  const previousRow = previousSection.querySelector(`li.session-row[data-session-id="${PASSKEY_ID}"]`);
  click(ui, previousRow.querySelector('[data-command="session-revoke"]'));
  click(ui, previousRow.querySelector('[data-command="session-confirm-revoke"]'));
  assert.equal(previousRow.getAttribute('aria-busy'), 'true');

  const section = reopenSessionSettings(ui);
  assert.notEqual(section, previousSection);
  assert.equal(previousSection.isConnected, false);
  assert.equal(section.isConnected, true);
  assert.ok(section.querySelector('.account-sessions-loading'));
  assert.equal(await runInContext('loadAccountSessions()', ui.context), false);
  assert.ok(section.querySelector('.account-sessions-loading'));
  assert.ok(runInContext('accountSessionsState.pendingRevoke', ui.context));
  assert.equal(runInContext('accountSessionsState.reconcileAfterRevoke', ui.context), false);
  return { previousSection, previousRow, section };
}

function startDeferredRevoke(ui, id = PASSKEY_ID) {
  const section = ui.document.querySelector('#account-sessions-section');
  const targetRow = section.querySelector(`li.session-row[data-session-id="${id}"]`);
  click(ui, targetRow.querySelector('[data-command="session-revoke"]'));
  const confirm = targetRow.querySelector('[data-command="session-confirm-revoke"]');
  click(ui, confirm);
  assert.equal(targetRow.getAttribute('aria-busy'), 'true');
  assert.equal(runInContext('accountSessionsState.pendingRevoke.id', ui.context), id);
  return { section, targetRow, confirm };
}

function transitionSessionNetwork(ui, online) {
  ui.context.offline = !online;
  ui.context.navigator.onLine = online;
  runInContext(online
    ? 'accountSessionsReconnected(accountSessionsSection())'
    : 'showAccountSessionsOffline(accountSessionsSection())', ui.context);
}

function assertAccountSessionsIdle(ui, { reconcile = false } = {}) {
  assert.equal(runInContext('accountSessionsState.pendingRevoke', ui.context), null);
  assert.equal(runInContext('accountSessionsState.reconcileAfterRevoke', ui.context), reconcile);
  assert.equal(typeof runInContext('accountSessionsState.requestGeneration', ui.context), 'number');
}

for (const language of ['it', 'en']) {
  test(`${language}: own-session list renders current, methods, semantic times, approximate hints and escapes metadata`, async () => {
    const labels = messages[language];
    const data = { sessions: sampleSessions(), total: 3, has_more: false };
    const ui = await loadUi(language, data);
    const section = ui.document.querySelector('#account-sessions-section');
    const list = section.querySelector('.account-sessions-list');
    assert.ok(list);
    assert.equal(section.querySelectorAll('table').length, 0);
    const rows = section.querySelectorAll('li.session-row');
    assert.equal(rows.length, 3);
    assert.deepEqual(rows.map(row => row.dataset.sessionId), [CURRENT_ID, PASSKEY_ID, SESSION_ID]);
    assert.equal(rows[0].dataset.sessionCurrent, 'true');
    assert.equal(rows[0].querySelector('.session-current').textContent, labels.sessionsCurrent);
    assert.equal(section.querySelectorAll('.session-current').length, 1);
    assert.equal(rows[0].querySelector('[data-command="session-revoke"]'), null);
    assert.equal(rows[0].querySelectorAll('button').length, 0);
    assert.equal(section.querySelectorAll('[data-command="session-revoke"]').length, 2);

    assert.ok(rows[0].textContent.includes(labels.sessionMethodPassword));
    assert.ok(rows[1].textContent.includes(labels.sessionMethodPasskey));
    assert.ok(rows[2].textContent.includes(labels.sessionMethodGeneric));

    for (let index = 0; index < rows.length; index += 1) {
      const times = rows[index].querySelectorAll('time');
      assert.equal(times.length, 2);
      const created = runInContext(`timeLabel(${JSON.stringify(data.sessions[index].created_at)})`, ui.context);
      const expires = runInContext(`timeLabel(${JSON.stringify(data.sessions[index].expires_at)})`, ui.context);
      assert.equal(times[0].getAttribute('datetime'), data.sessions[index].created_at);
      assert.equal(times[0].textContent, created);
      assert.equal(times[1].getAttribute('datetime'), data.sessions[index].expires_at);
      assert.equal(times[1].textContent, expires);
    }

    for (const [index, methodKey] of [[1, 'sessionMethodPasskey'], [2, 'sessionMethodGeneric']]) {
      const button = rows[index].querySelector('[data-command="session-revoke"]');
      assert.equal(button.dataset.id, data.sessions[index].id);
      assert.equal(button.textContent, labels.sessionsRevoke);
      const date = runInContext(`timeLabel(${JSON.stringify(data.sessions[index].created_at)})`, ui.context);
      assert.equal(button.getAttribute('aria-label'),
        labels.sessionsRevokeAria.replace('{method}', labels[methodKey]).replace('{date}', date));
    }

    assert.ok(rows[1].textContent.includes(labels.sessionBrowserHint));
    assert.ok(rows[1].textContent.includes(labels.sessionNetworkHint));
    assert.ok(rows[1].textContent.includes('198.51.100.0'));
    assert.equal(rows[2].querySelector('.session-agent'), null);
    assert.equal(rows[2].querySelector('.session-network'), null);

    // Hostile User-Agent text is displayed as text, never parsed as markup or
    // copied into an attribute. The stub stores text nodes decoded and escapes
    // only &, < and > when serializing (as browsers do for text content), so a
    // literal &quot; serialization assertion would test the stub rather than safety.
    assert.equal(section.querySelectorAll('img, script, iframe, object, embed').length, 0);
    assert.ok(rows[1].textContent.includes(HOSTILE_AGENT));
    const agent = rows[1].querySelector('.session-agent');
    assert.ok(agent);
    assert.ok([...agent.children].some(child => child.nodeType === 3 && child.data.includes(HOSTILE_AGENT)),
      'hostile user agent remains a text node');
    assert.ok(rows[1].querySelector('.session-network').textContent.includes('198.51.100.0'));
    for (const element of [section, ...elementDescendants(section)]) {
      for (const [name, value] of element.attrs) {
        assert.ok(!name.startsWith('on'), `${element.tagName} must not carry event handler ${name}`);
        assert.ok(!value.includes(HOSTILE_AGENT) && !value.includes('onerror=') && !value.includes('198.51.100.0'),
          `${element.tagName} ${name} must not contain metadata as markup`);
      }
    }
    assert.ok(!section.innerHTML.includes('<img src=x'));

    const rendered = section.innerHTML.toLowerCase();
    for (const forbidden of ['last activity', 'ultima attività', 'last seen', 'last_seen', 'token_hash', 'credential_id', 'user_id']) {
      assert.ok(!rendered.includes(forbidden), forbidden);
    }
  });
}

test('methods outside password and verified passkey render the generic session label', () => {
  const ui = createSessionUi({ language: 'en' });
  for (const [literal, expected] of [
    ['"password"', 'sessionMethodPassword'], ['"passkey"', 'sessionMethodPasskey'],
    ['"session"', 'sessionMethodGeneric'], ['"webauthn"', 'sessionMethodGeneric'],
    ['null', 'sessionMethodGeneric'], ['undefined', 'sessionMethodGeneric'],
  ]) {
    assert.equal(runInContext(`accountSessionsMethodKey(${literal})`, ui.context), expected, literal);
  }
});

test('unexpected server fields and secrets are never rendered by the session section', async () => {
  const secret = {
    token_hash: 'synthetic-secret-hash-value', token: 'synthetic-bearer-secret-value',
    user_id: 'synthetic-other-user-id', credential_id: 'synthetic-credential-id',
    last_seen_at: '2026-12-18T09:59:59.000Z', full_ip: '203.0.113.77', cookie: 'sa_session=synthetic',
  };
  const sessions = sampleSessions().map(row => ({ ...row, ...secret }));
  const ui = await loadUi('en', { sessions, total: sessions.length, has_more: false });
  const html = ui.document.querySelector('#account-sessions-section').innerHTML;
  for (const value of Object.values(secret)) assert.ok(!html.includes(value), value);
  assert.ok(!html.includes('last_seen_at'));
});

test('capped, empty and only-current lists are explicit and never invent rows', async () => {
  let ui = await loadUi('en', { sessions: sampleSessions().slice(0, 2), total: 7, has_more: true });
  let section = ui.document.querySelector('#account-sessions-section');
  assert.equal(section.querySelector('.account-sessions-cap').textContent, messages.en.sessionsCapped);
  assert.equal(section.querySelectorAll('li.session-row').length, 2);

  ui = await loadUi('it', { sessions: sampleSessions().slice(0, 1), total: 4 });
  section = ui.document.querySelector('#account-sessions-section');
  assert.equal(section.querySelector('.account-sessions-cap').textContent, messages.it.sessionsCapped);
  assert.equal(section.querySelector('.account-sessions-empty').textContent, messages.it.sessionsNoOthers);

  ui = await loadUi('en', { sessions: [], total: 0, has_more: false });
  section = ui.document.querySelector('#account-sessions-section');
  assert.equal(section.querySelector('.account-sessions-empty').textContent, messages.en.sessionsEmpty);
  assert.equal(section.querySelector('.account-sessions-list'), null);
  assert.equal(section.querySelectorAll('[data-command="session-revoke"]').length, 0);

  ui = await loadUi('it', { sessions: [sessionRow()], total: 1, has_more: false });
  section = ui.document.querySelector('#account-sessions-section');
  assert.equal(section.querySelector('.account-sessions-empty').textContent, messages.it.sessionsNoOthers);
  assert.equal(section.querySelectorAll('li.session-row').length, 1);
  assert.equal(section.querySelectorAll('.session-current').length, 1);
  assert.equal(section.querySelectorAll('[data-command="session-revoke"]').length, 0);
});

test('loading, explicit refresh, localised failures and retry behave without raw error leakage', async () => {
  const pending = deferred();
  let calls = 0;
  const ui = createSessionUi({
    language: 'en',
    listSessions: () => { calls += 1; return pending.promise; },
  });
  const section = mountSession(ui);
  assert.ok(section.querySelector('.account-sessions-loading'));
  const headRefresh = () => section.querySelector('.account-sessions-head [data-command="sessions-refresh"]');
  assert.equal(headRefresh().disabled, false);
  const first = runInContext('loadAccountSessions()', ui.context);
  assert.equal(calls, 1);
  assert.equal(headRefresh().disabled, true);
  pending.resolve({ sessions: sampleSessions(), total: 3, has_more: false });
  assert.equal(await first, true);
  assert.equal(section.querySelector('.account-sessions-loading'), null);
  assert.equal(section.querySelectorAll('li.session-row').length, 3);
  assert.equal(headRefresh().disabled, false);
  assert.equal(headRefresh().textContent, messages.en.sessionsRefresh);

  const refreshPending = deferred();
  ui.context.api.listSessions = () => { calls += 1; return refreshPending.promise; };
  const refresh = runInContext('loadAccountSessions({ refresh: true })', ui.context);
  assert.equal(section.querySelector('.account-sessions-status').textContent, messages.en.sessionsRefreshing);
  assert.equal(section.querySelectorAll('li.session-row').length, 3);
  assert.equal(section.querySelector('.account-sessions-loading'), null);
  refreshPending.resolve({ sessions: [sampleSessions()[0]], total: 1, has_more: false });
  assert.equal(await refresh, true);
  assert.equal(section.querySelector('.account-sessions-status').textContent, '');
  assert.equal(section.querySelectorAll('li.session-row').length, 1);
  assert.ok(section.querySelector('.account-sessions-empty').textContent.includes(messages.en.sessionsNoOthers));

  ui.context.api.listSessions = async () => { throw apiError('SERVER_ERROR', 500, 'Synthetic raw <secret>'); };
  assert.equal(await runInContext('loadAccountSessions()', ui.context), false);
  const errorBox = section.querySelector('.account-sessions-error');
  assert.equal(errorBox.hidden, false);
  assert.equal(errorBox.textContent, messages.en.sessionsLoadError);
  assert.ok(!section.innerHTML.includes('Synthetic raw'));
  const retry = section.querySelector('#account-sessions-body [data-command="sessions-refresh"]');
  assert.ok(retry);
  assert.equal(retry.textContent, messages.en.sessionsRetry);
  assert.equal(headRefresh().disabled, false);

  ui.context.api.listSessions = async () => ({ sessions: sampleSessions(), total: 3, has_more: false });
  assert.equal(await runInContext('loadAccountSessions()', ui.context), true);
  assert.equal(errorBox.hidden, true);
  assert.equal(errorBox.textContent, '');
  assert.equal(section.querySelectorAll('li.session-row').length, 3);

  ui.context.api.listSessions = async () => { throw apiError('SHARED_DEMO_SESSIONS', 403, 'Synthetic raw shared'); };
  assert.equal(await runInContext('loadAccountSessions()', ui.context), false);
  assert.equal(errorBox.hidden, false);
  assert.equal(errorBox.textContent, messages.en.sessionsUnavailable);
  assert.equal(section.querySelector('#account-sessions-body').innerHTML, '');
  assert.equal(section.querySelectorAll('li.session-row').length, 0);
  assert.ok(!section.innerHTML.includes('Synthetic raw shared'));
  assert.deepEqual(ui.guardCalls, []);
});

test('a 401 load error uses the localised message and does not call local purge primitives', async () => {
  const ui = createSessionUi({
    language: 'en',
    listSessions: async () => { throw apiError('AUTH_REQUIRED', 401, 'Synthetic raw'); },
  });
  const section = mountSession(ui);
  assert.equal(await runInContext('loadAccountSessions()', ui.context), false);
  assert.equal(section.querySelector('.account-sessions-error').textContent, messages.en.authRequired);
  assert.deepEqual(ui.guardCalls, []);
  assert.deepEqual(ui.pendingOps, []);
});

for (const { ordering, staleError = false } of [
  { ordering: 'stale response before DELETE success' },
  { ordering: 'stale response after DELETE success' },
  { ordering: 'stale error before DELETE success', staleError: true },
  { ordering: 'stale error after DELETE success', staleError: true },
]) {
  test(`revoke invalidates a pending refresh: ${ordering}`, async () => {
    const staleList = deferred();
    const deletion = deferred();
    const deleteCalls = [];
    let refreshCalls = 0;
    const ui = await loadUi('en', { sessions: sampleSessions(), total: 3, has_more: false }, {
      revokeSession: id => { deleteCalls.push(id); return deletion.promise; },
    });
    const section = ui.document.querySelector('#account-sessions-section');
    const targetRow = section.querySelector(`li.session-row[data-session-id="${PASSKEY_ID}"]`);
    const refreshButton = section.querySelector('.account-sessions-head [data-command="sessions-refresh"]');
    ui.context.api.listSessions = () => { refreshCalls += 1; return staleList.promise; };

    const refreshing = runInContext('loadAccountSessions({ refresh: true })', ui.context);
    assert.equal(refreshCalls, 1);
    assert.equal(refreshButton.disabled, true);
    assert.equal(refreshButton.textContent, messages.en.sessionsRefreshing);

    click(ui, targetRow.querySelector('[data-command="session-revoke"]'));
    ui.context.confirmTarget = targetRow.querySelector('[data-command="session-confirm-revoke"]');
    const revoking = runInContext('confirmAccountSessionRevoke(confirmTarget)', ui.context);
    assert.deepEqual(deleteCalls, [PASSKEY_ID]);
    assert.equal(targetRow.getAttribute('aria-busy'), 'true');
    assert.ok(targetRow.querySelector('.session-confirm'));
    assert.equal(ui.context.confirmTarget.textContent, messages.en.sessionsRevoking);
    const generationAtRevoke = runInContext('accountSessionsState.requestGeneration', ui.context);
    assert.equal(refreshButton.disabled, true, 'Refresh cannot bypass the outstanding DELETE');
    assert.equal(refreshButton.textContent, messages.en.sessionsRefresh);

    const resolveStaleList = () => {
      if (staleError) staleList.reject(apiError('SERVER_ERROR', 500, 'Synthetic stale raw <secret>'));
      else staleList.resolve({ sessions: sampleSessions(), total: 3, has_more: false });
    };
    if (ordering.includes('before DELETE')) {
      resolveStaleList();
      assert.equal(await refreshing, false);
      assert.equal(section.querySelector(`li.session-row[data-session-id="${PASSKEY_ID}"]`), targetRow);
      assert.ok(targetRow.querySelector('.session-confirm'));
      assert.equal(targetRow.getAttribute('aria-busy'), 'true');
      deletion.resolve({ id: PASSKEY_ID, revoked_at: '2026-12-18T10:00:00.000Z' });
      await revoking;
    } else {
      deletion.resolve({ id: PASSKEY_ID, revoked_at: '2026-12-18T10:00:00.000Z' });
      await revoking;
      resolveStaleList();
      assert.equal(await refreshing, false);
    }

    assert.deepEqual(deleteCalls, [PASSKEY_ID]);
    assert.equal(refreshCalls, 1);
    assert.equal(targetRow.isConnected, false);
    assert.equal(section.querySelector(`li.session-row[data-session-id="${PASSKEY_ID}"]`), null);
    assert.equal(section.querySelector('.session-confirm'), null);
    assert.equal(section.querySelector('.account-sessions-status').textContent, messages.en.sessionsRevoked);
    assert.equal(section.querySelector('.account-sessions-error').hidden, true);
    assert.equal(section.querySelector('.account-sessions-error').textContent, '');
    assert.ok(!section.innerHTML.includes('Synthetic stale raw'));
    assert.equal(refreshButton.disabled, false);
    assert.equal(refreshButton.textContent, messages.en.sessionsRefresh);
    assert.equal(runInContext('accountSessionsState.requestGeneration', ui.context), generationAtRevoke);
    const next = section.querySelector('[data-command="session-revoke"]');
    assert.equal(next.dataset.id, SESSION_ID);
    assert.equal(ui.document.activeElement, next);
    assertAccountSessionsIdle(ui);
    assert.deepEqual(ui.guardCalls, []);
    assert.deepEqual(ui.pendingOps, []);
  });
}

test('DELETE success resumes the initial load in a reopened Settings section without touching the detached one', async () => {
  const deletion = deferred();
  const revocations = [];
  const initial = { sessions: sampleSessions(), total: 3, has_more: false };
  const refreshed = { sessions: sampleSessions().filter(row => row.id !== PASSKEY_ID), total: 2, has_more: false };
  let lists = 0;
  const ui = await loadUi('en', initial, {
    listSessions: async () => { lists += 1; return lists === 1 ? initial : refreshed; },
    revokeSession: id => { revocations.push(id); return deletion.promise; },
  });
  const { previousSection, previousRow, section } = await startDeferredRevokeAndReopen(ui);
  assert.deepEqual(revocations, [PASSKEY_ID]);
  assert.equal(lists, 1, 'the new initial GET waits for the global mutation');

  deletion.resolve({ id: PASSKEY_ID, revoked_at: '2026-12-18T10:00:00.000Z' });
  await settle();

  assert.equal(runInContext('accountSessionsSection()', ui.context), section);
  assert.equal(previousSection.isConnected, false);
  assert.equal(previousRow.getAttribute('aria-busy'), 'true');
  assert.ok(previousRow.querySelector('.session-confirm'));
  assert.equal(previousSection.querySelector('.account-sessions-status').textContent, '');
  assert.equal(previousSection.querySelector('.account-sessions-error').hidden, true);
  assert.equal(lists, 2, 'only one authoritative GET resumes the reopened section');
  assert.deepEqual(revocations, [PASSKEY_ID]);
  assert.equal(section.querySelector('.account-sessions-loading'), null);
  assert.deepEqual([...section.querySelectorAll('li.session-row')].map(row => row.dataset.sessionId), [CURRENT_ID, SESSION_ID]);
  assert.equal(section.querySelector(`[data-session-id="${PASSKEY_ID}"]`), null);
  assert.equal(section.querySelector('.account-sessions-status').textContent, '');
  assert.equal(section.querySelector('.account-sessions-error').hidden, true);
  assert.equal(section.querySelector('.account-sessions-error').textContent, '');
  assertAccountSessionsIdle(ui);
  assert.deepEqual(ui.guardCalls, []);
  assert.deepEqual(ui.pendingOps, []);
});

test('a deferred DELETE failure refreshes a reopened section without leaking the old error or removing its target', async () => {
  const deletion = deferred();
  const revocations = [];
  const current = { sessions: sampleSessions(), total: 3, has_more: false };
  let lists = 0;
  const ui = await loadUi('en', current, {
    listSessions: async () => { lists += 1; return current; },
    revokeSession: id => { revocations.push(id); return deletion.promise; },
  });
  const { previousSection, previousRow, section } = await startDeferredRevokeAndReopen(ui);
  assert.deepEqual(revocations, [PASSKEY_ID]);
  assert.equal(lists, 1);

  deletion.reject(apiError('SERVER_ERROR', 500, 'Synthetic detached raw <secret>'));
  await settle();

  assert.equal(runInContext('accountSessionsSection()', ui.context), section);
  assert.equal(previousRow.getAttribute('aria-busy'), 'true');
  assert.ok(previousRow.querySelector('.session-confirm'));
  assert.equal(previousSection.querySelector('.account-sessions-status').textContent, '');
  assert.equal(previousSection.querySelector('.account-sessions-error').hidden, true);
  assert.equal(lists, 2, 'only one authoritative GET follows the old failure');
  assert.deepEqual(revocations, [PASSKEY_ID]);
  assert.equal(section.querySelector('.account-sessions-loading'), null);
  assert.equal(section.querySelectorAll('li.session-row').length, 3);
  assert.ok(section.querySelector(`li.session-row[data-session-id="${PASSKEY_ID}"]`));
  assert.equal(section.querySelector('.session-confirm'), null);
  assert.equal(section.querySelector('.account-sessions-status').textContent, '');
  assert.equal(section.querySelector('.account-sessions-error').hidden, true);
  assert.equal(section.querySelector('.account-sessions-error').textContent, '');
  assert.ok(!section.innerHTML.includes('Synthetic detached raw'));
  assertAccountSessionsIdle(ui);
  assert.deepEqual(ui.guardCalls, []);
  assert.deepEqual(ui.pendingOps, []);
});

test('SESSION_NOT_FOUND after reopening resumes the current list without leaking the old gone status', async () => {
  const deletion = deferred();
  const revocations = [];
  const initial = { sessions: sampleSessions(), total: 3, has_more: false };
  const refreshed = { sessions: sampleSessions().filter(row => row.id !== PASSKEY_ID), total: 2, has_more: false };
  let lists = 0;
  const ui = await loadUi('en', initial, {
    listSessions: async () => { lists += 1; return lists === 1 ? initial : refreshed; },
    revokeSession: id => { revocations.push(id); return deletion.promise; },
  });
  const { previousSection, previousRow, section } = await startDeferredRevokeAndReopen(ui);
  assert.deepEqual(revocations, [PASSKEY_ID]);
  assert.equal(lists, 1);

  deletion.reject(apiError('SESSION_NOT_FOUND', 404, 'Synthetic detached missing'));
  await settle();

  assert.equal(runInContext('accountSessionsSection()', ui.context), section);
  assert.equal(previousRow.getAttribute('aria-busy'), 'true');
  assert.ok(previousRow.querySelector('.session-confirm'));
  assert.equal(previousSection.querySelector('.account-sessions-status').textContent, '');
  assert.equal(previousSection.querySelector('.account-sessions-error').hidden, true);
  assert.equal(lists, 2, 'the reopened section gets its own authoritative GET');
  assert.deepEqual(revocations, [PASSKEY_ID]);
  assert.equal(section.querySelector('.account-sessions-loading'), null);
  assert.deepEqual([...section.querySelectorAll('li.session-row')].map(row => row.dataset.sessionId), [CURRENT_ID, SESSION_ID]);
  assert.equal(section.querySelector(`[data-session-id="${PASSKEY_ID}"]`), null);
  assert.equal(section.querySelector('.account-sessions-status').textContent, '');
  assert.notEqual(section.querySelector('.account-sessions-status').textContent, messages.en.sessionsGone);
  assert.equal(section.querySelector('.account-sessions-error').hidden, true);
  assert.ok(!section.innerHTML.includes('Synthetic detached missing'));
  assertAccountSessionsIdle(ui);
  assert.deepEqual(ui.guardCalls, []);
  assert.deepEqual(ui.pendingOps, []);
});

for (const outcome of ['success', 'generic failure']) {
  test(`offline/reconnect replaces the target DOM during DELETE and ${outcome} reconciles exactly once`, async () => {
    const deletion = deferred();
    const revocations = [];
    const initial = { sessions: sampleSessions(), total: 3, has_more: false };
    const reconciled = outcome === 'success'
      ? { sessions: sampleSessions().filter(row => row.id !== PASSKEY_ID), total: 2, has_more: false }
      : initial;
    let lists = 0;
    const ui = await loadUi('en', initial, {
      listSessions: async () => { lists += 1; return lists === 1 ? initial : reconciled; },
      revokeSession: id => { revocations.push(id); return deletion.promise; },
    });
    const { section, targetRow } = startDeferredRevoke(ui);
    const job = runInContext('accountSessionsState.pendingRevoke', ui.context);
    const generationAtRevoke = runInContext('accountSessionsState.requestGeneration', ui.context);
    const detachedHtml = targetRow.innerHTML;

    transitionSessionNetwork(ui, false);
    assert.equal(runInContext('accountSessionsState.pendingRevoke', ui.context), job);
    assert.equal(runInContext('accountSessionsState.entries.size', ui.context), 0);
    assert.equal(runInContext('accountSessionsState.confirmation', ui.context), null);
    assert.ok(runInContext('accountSessionsState.requestGeneration', ui.context) > generationAtRevoke);
    assert.equal(section.querySelectorAll('li.session-row').length, 0);
    assert.ok(section.querySelector('.account-sessions-offline'));
    assert.equal(section.querySelector('[data-command="sessions-refresh"]').disabled, true);
    assert.equal(targetRow.isConnected, false);

    assert.equal(await runInContext('loadAccountSessions({ refresh: true })', ui.context), false);
    assert.equal(lists, 1);
    transitionSessionNetwork(ui, true);
    assert.equal(runInContext('accountSessionsState.pendingRevoke', ui.context), job);
    assert.equal(runInContext('accountSessionsState.reconcileAfterRevoke', ui.context), false);
    assert.equal(await runInContext('loadAccountSessions()', ui.context), false);
    assert.equal(lists, 1, 'reconnect and repeated loads cannot bypass the pending DELETE');
    assert.equal(section.querySelectorAll('li.session-row').length, 0);
    assert.equal(section.querySelector('.account-sessions-status').textContent, '');
    assert.equal(section.querySelector('.account-sessions-error').hidden, true);
    assert.equal(section.querySelector('[data-command="sessions-refresh"]').disabled, true);
    const generationBeforeSettlement = runInContext('accountSessionsState.requestGeneration', ui.context);

    if (outcome === 'success') deletion.resolve({ id: PASSKEY_ID, revoked_at: '2026-12-18T10:00:00.000Z' });
    else deletion.reject(apiError('SERVER_ERROR', 500, 'Synthetic replaced raw <secret>'));
    await settle();

    assert.equal(lists, 2, 'settlement issues one authoritative GET for the current section');
    assert.deepEqual(revocations, [PASSKEY_ID]);
    assert.deepEqual([...section.querySelectorAll('li.session-row')].map(row => row.dataset.sessionId),
      outcome === 'success' ? [CURRENT_ID, SESSION_ID] : [CURRENT_ID, PASSKEY_ID, SESSION_ID]);
    assert.equal(targetRow.isConnected, false);
    assert.equal(targetRow.getAttribute('aria-busy'), 'true');
    assert.equal(targetRow.innerHTML, detachedHtml, 'the detached confirmation is never restored or removed');
    assert.equal(section.querySelector('.account-sessions-status').textContent, '');
    assert.equal(section.querySelector('.account-sessions-error').hidden, true);
    assert.equal(section.querySelector('.account-sessions-error').textContent, '');
    assert.ok(!section.innerHTML.includes('Synthetic replaced raw'));
    assert.equal(section.querySelector('[data-command="sessions-refresh"]').disabled, false);
    assertAccountSessionsIdle(ui);
    assert.equal(runInContext('accountSessionsState.requestGeneration', ui.context), generationBeforeSettlement + 1);
    assert.deepEqual(ui.guardCalls, []);
    assert.deepEqual(ui.pendingOps, []);
  });
}

test('DELETE settlement while offline retains one reconcile intent until reconnect without leaking failure state', async () => {
  const deletion = deferred();
  const current = { sessions: sampleSessions(), total: 3, has_more: false };
  let lists = 0;
  const ui = await loadUi('en', current, {
    listSessions: async () => { lists += 1; return current; },
    revokeSession: () => deletion.promise,
  });
  const { section, targetRow } = startDeferredRevoke(ui);
  const detachedHtml = targetRow.innerHTML;
  transitionSessionNetwork(ui, false);

  deletion.reject(apiError('SERVER_ERROR', 500, 'Synthetic offline settlement raw'));
  await settle();

  assert.equal(lists, 1, 'no GET is possible while offline');
  assertAccountSessionsIdle(ui, { reconcile: true });
  assert.ok(section.querySelector('.account-sessions-offline'));
  assert.equal(section.querySelectorAll('li.session-row').length, 0);
  assert.equal(section.querySelector('.account-sessions-status').textContent, '');
  assert.equal(section.querySelector('.account-sessions-error').hidden, true);
  assert.equal(section.querySelector('[data-command="sessions-refresh"]').disabled, true);
  assert.equal(targetRow.getAttribute('aria-busy'), 'true');
  assert.equal(targetRow.innerHTML, detachedHtml);
  const generationBeforeReconnect = runInContext('accountSessionsState.requestGeneration', ui.context);

  transitionSessionNetwork(ui, true);
  await settle();

  assert.equal(lists, 2, 'the first reconnect consumes exactly one reconciliation');
  assert.equal(section.querySelectorAll('li.session-row').length, 3);
  assert.ok(section.querySelector(`[data-session-id="${PASSKEY_ID}"]`));
  assert.ok(section.querySelector('.account-sessions-offline') === null);
  assert.equal(section.querySelector('.account-sessions-status').textContent, '');
  assert.equal(section.querySelector('.account-sessions-error').hidden, true);
  assert.ok(!section.innerHTML.includes('Synthetic offline settlement raw'));
  assert.equal(section.querySelector('[data-command="sessions-refresh"]').disabled, false);
  assertAccountSessionsIdle(ui);
  assert.equal(runInContext('accountSessionsState.requestGeneration', ui.context), generationBeforeReconnect + 1);
  assert.deepEqual(ui.guardCalls, []);
  assert.deepEqual(ui.pendingOps, []);
});

test('closing Settings without reopening clears DELETE state without fetching and a later mount loads normally', async () => {
  const deletion = deferred();
  const initial = { sessions: sampleSessions(), total: 3, has_more: false };
  const refreshed = { sessions: sampleSessions().filter(row => row.id !== PASSKEY_ID), total: 2, has_more: false };
  let lists = 0;
  const ui = await loadUi('en', initial, {
    listSessions: async () => { lists += 1; return lists === 1 ? initial : refreshed; },
    revokeSession: () => deletion.promise,
  });
  const { section: previousSection, targetRow } = startDeferredRevoke(ui);
  const detachedHtml = targetRow.innerHTML;
  const generationAtClose = runInContext('accountSessionsState.requestGeneration', ui.context);
  ui.context.modalVersion += 1;
  ui.document.root.innerHTML = '';

  deletion.resolve({ id: PASSKEY_ID, revoked_at: '2026-12-18T10:00:00.000Z' });
  await settle();

  assert.equal(lists, 1, 'an absent Settings section is not fetched in the background');
  assertAccountSessionsIdle(ui, { reconcile: true });
  assert.equal(runInContext('accountSessionsState.requestGeneration', ui.context), generationAtClose);
  assert.equal(previousSection.isConnected, false);
  assert.equal(targetRow.getAttribute('aria-busy'), 'true');
  assert.equal(targetRow.innerHTML, detachedHtml);
  assert.equal(previousSection.querySelector('.account-sessions-status').textContent, '');
  assert.equal(previousSection.querySelector('.account-sessions-error').hidden, true);

  ui.context.modalVersion += 1;
  const section = mountSession(ui);
  assert.equal(await runInContext('loadAccountSessions()', ui.context), true);
  assert.equal(lists, 2);
  assert.deepEqual([...section.querySelectorAll('li.session-row')].map(row => row.dataset.sessionId), [CURRENT_ID, SESSION_ID]);
  assert.equal(section.querySelector('[data-command="sessions-refresh"]').disabled, false);
  assertAccountSessionsIdle(ui);
  assert.equal(runInContext('accountSessionsState.requestGeneration', ui.context), generationAtClose + 1);
});

for (const change of ['user changed', 'logout']) {
  test(`DELETE settlement after ${change} never loads or mutates the previous user's UI`, async () => {
    const deletion = deferred();
    const current = { sessions: sampleSessions(), total: 3, has_more: false };
    let lists = 0;
    const ui = await loadUi('en', current, {
      listSessions: async () => { lists += 1; return current; },
      revokeSession: () => deletion.promise,
    });
    const { previousSection, previousRow, section } = await startDeferredRevokeAndReopen(ui);
    const previousHtml = previousRow.innerHTML;
    if (change === 'user changed') ui.context.session = { user: { id: 'synthetic-other-user' } };
    else ui.context.session = null;
    const generationBeforeSettlement = runInContext('accountSessionsState.requestGeneration', ui.context);

    deletion.reject(apiError('SERVER_ERROR', 500, 'Synthetic old user raw'));
    await settle();

    assert.equal(lists, 1, 'the old job cannot trigger a list for another user or a logout');
    assertAccountSessionsIdle(ui);
    assert.equal(runInContext('accountSessionsState.requestGeneration', ui.context), generationBeforeSettlement);
    assert.equal(previousRow.getAttribute('aria-busy'), 'true');
    assert.equal(previousRow.innerHTML, previousHtml);
    assert.equal(previousSection.querySelector('.account-sessions-status').textContent, '');
    assert.equal(previousSection.querySelector('.account-sessions-error').hidden, true);
    assert.ok(section.querySelector('.account-sessions-loading'));
    assert.equal(section.querySelector('.account-sessions-status').textContent, '');
    assert.equal(section.querySelector('.account-sessions-error').hidden, true);
    assert.ok(!section.innerHTML.includes('Synthetic old user raw'));

    if (change === 'user changed') {
      assert.equal(await runInContext('loadAccountSessions()', ui.context), true);
      assert.equal(lists, 2, 'only a new initial load fetches the current user');
      assert.equal(section.querySelectorAll('li.session-row').length, 3);
      assertAccountSessionsIdle(ui);
      assert.equal(runInContext('accountSessionsState.requestGeneration', ui.context), generationBeforeSettlement + 1);
    } else {
      assert.equal(await runInContext('loadAccountSessions()', ui.context), false);
      assert.equal(lists, 1);
    }
    assert.deepEqual(ui.guardCalls, []);
    assert.deepEqual(ui.pendingOps, []);
  });
}

for (const outcome of ['success', 'failure']) {
  test(`a different user loads and revokes independently while the previous user's DELETE settles with ${outcome}`, async () => {
    const deletion = deferred();
    const otherCurrentId = '44444444-4444-4444-8444-444444444444';
    const otherRemoteId = '55555555-5555-4555-8555-555555555555';
    const initial = { sessions: sampleSessions(), total: 3, has_more: false };
    const other = {
      sessions: [
        sessionRow({ id: otherCurrentId, user_agent_short: 'Synthetic User B Current' }),
        sessionRow({ id: otherRemoteId, current: false, method: 'session', user_agent_short: 'Synthetic User B Other' }),
      ],
      total: 2,
      has_more: false,
    };
    let lists = 0;
    const revocations = [];
    const ui = await loadUi('en', initial, {
      listSessions: async () => { lists += 1; return lists === 1 ? initial : other; },
      revokeSession: id => {
        revocations.push(id);
        return id === PASSKEY_ID
          ? deletion.promise
          : Promise.resolve({ id, revoked_at: '2026-12-18T10:00:00.000Z' });
      },
    });
    const { previousSection, previousRow, section } = await startDeferredRevokeAndReopen(ui);
    const job = runInContext('accountSessionsState.pendingRevoke', ui.context);
    const previousHtml = previousSection.innerHTML;
    ui.context.session = {
      user: { id: 'synthetic-user-b', name: 'Synthetic User B', email: 'user-b@example.invalid' },
    };

    assert.equal(await runInContext('loadAccountSessions()', ui.context), true);
    assert.equal(lists, 2, 'the new user gets exactly one initial GET despite the old pending DELETE');
    assert.equal(runInContext('accountSessionsState.pendingRevoke', ui.context), job);
    assert.deepEqual([...section.querySelectorAll('li.session-row')].map(row => row.dataset.sessionId),
      [otherCurrentId, otherRemoteId]);
    assert.equal(section.querySelector(`[data-session-id="${PASSKEY_ID}"]`), null);
    assert.equal(section.querySelector('.account-sessions-loading'), null);
    assert.equal(section.querySelector('.account-sessions-status').textContent, '');
    assert.equal(section.querySelector('.account-sessions-error').hidden, true);
    assert.ok(!section.innerHTML.includes(HOSTILE_AGENT));

    runInContext('accountSessionsReconnected(accountSessionsSection())', ui.context);
    assert.equal(runInContext('accountSessionsState.pendingRevoke', ui.context), job);
    assert.equal(runInContext('accountSessionsState.reconcileAfterRevoke', ui.context), false);
    assert.equal(section.querySelector('.account-sessions-head [data-command="sessions-refresh"]').disabled, false);
    assert.equal(lists, 2, 'reconnect does not refetch or block the independent user');
    click(ui, section.querySelector(`[data-session-id="${otherRemoteId}"] [data-command="session-revoke"]`));
    assert.equal(section.querySelector('.session-confirm'), null, 'confirmation conservatively waits for the old DELETE');

    const otherHtml = section.innerHTML;
    const generationBeforeSettlement = runInContext('accountSessionsState.requestGeneration', ui.context);
    if (outcome === 'success') deletion.resolve({ id: PASSKEY_ID, revoked_at: '2026-12-18T10:00:00.000Z' });
    else deletion.reject(apiError('SERVER_ERROR', 500, 'Synthetic previous user raw <secret>'));
    await settle();

    assertAccountSessionsIdle(ui);
    assert.equal(lists, 2, 'old settlement cannot fetch for the new user');
    assert.deepEqual(revocations, [PASSKEY_ID]);
    assert.equal(section.innerHTML, otherHtml, 'old settlement leaves the new user DOM and status unchanged');
    assert.equal(previousSection.innerHTML, previousHtml, 'old settlement also leaves the detached UI unchanged');
    assert.equal(runInContext('accountSessionsState.requestGeneration', ui.context), generationBeforeSettlement);
    assert.ok(!section.innerHTML.includes('Synthetic previous user raw'));

    assert.equal(await runInContext('loadAccountSessions({ refresh: true })', ui.context), true);
    assert.equal(lists, 3);
    assert.deepEqual([...section.querySelectorAll('li.session-row')].map(row => row.dataset.sessionId),
      [otherCurrentId, otherRemoteId]);
    const targetRow = section.querySelector(`[data-session-id="${otherRemoteId}"]`);
    click(ui, targetRow.querySelector('[data-command="session-revoke"]'));
    assert.ok(targetRow.querySelector('.session-confirm'));
    click(ui, targetRow.querySelector('[data-command="session-confirm-revoke"]'));
    await settle();

    assert.deepEqual(revocations, [PASSKEY_ID, otherRemoteId]);
    assert.equal(lists, 3, 'the new direct revoke succeeds without a deferred reconciliation GET');
    assert.equal(section.querySelector(`[data-session-id="${otherRemoteId}"]`), null);
    assert.equal(section.querySelector('.account-sessions-status').textContent, messages.en.sessionsRevoked);
    assert.equal(section.querySelector('.account-sessions-error').hidden, true);
    assertAccountSessionsIdle(ui);
    assert.deepEqual(ui.guardCalls, []);
    assert.deepEqual(ui.pendingOps, []);
  });
}

for (const language of ['it', 'en']) {
  test(`${language}: revoke confirmation stays inside the target row and Keep restores the action without calling the API`, async () => {
    const labels = messages[language];
    const calls = [];
    const ui = await loadUi(language, { sessions: sampleSessions(), total: 3, has_more: false }, {
      revokeSession: async id => { calls.push(id); return { id, revoked_at: '2026-12-18T10:00:00.000Z' }; },
    });
    const section = ui.document.querySelector('#account-sessions-section');
    const rows = section.querySelectorAll('li.session-row');
    const targetRow = rows[1];
    const original = targetRow.querySelector('[data-command="session-revoke"]');
    assert.equal(original.dataset.id, PASSKEY_ID);

    click(ui, original);
    assert.deepEqual(calls, []);
    assert.equal(section.querySelectorAll('li.session-row').length, 3);
    const confirmation = targetRow.querySelector('.session-confirm');
    assert.ok(confirmation);
    assert.equal(rows[0].querySelector('.session-confirm'), null);
    assert.equal(rows[2].querySelector('.session-confirm'), null);
    assert.equal(rows[2].querySelector('[data-command="session-revoke"]').dataset.id, SESSION_ID);
    assert.equal(confirmation.getAttribute('role'), 'group');
    assert.equal(confirmation.getAttribute('aria-label'), labels.sessionsConfirmTitle);
    assert.ok(confirmation.textContent.includes(labels.sessionsConfirmTitle));
    assert.ok(confirmation.textContent.includes(labels.sessionsConfirmExplain));
    const keep = confirmation.querySelector('[data-command="session-keep"]');
    const confirm = confirmation.querySelector('[data-command="session-confirm-revoke"]');
    assert.equal(keep.textContent, labels.sessionsKeep);
    assert.equal(confirm.textContent, labels.sessionsConfirmRevoke);
    assert.equal(keep.dataset.id, PASSKEY_ID);
    assert.equal(confirm.dataset.id, PASSKEY_ID);
    assert.equal(ui.document.activeElement, keep);

    click(ui, keep);
    assert.deepEqual(calls, []);
    assert.equal(targetRow.querySelector('.session-confirm'), null);
    const restored = targetRow.querySelector('[data-command="session-revoke"]');
    assert.ok(restored);
    assert.equal(restored.dataset.id, PASSKEY_ID);
    assert.equal(restored.textContent, labels.sessionsRevoke);
    assert.equal(restored.disabled, false);
    assert.equal(ui.document.activeElement, restored);
    assert.equal(section.querySelectorAll('li.session-row').length, 3);
    assert.deepEqual(ui.guardCalls, []);
    assert.deepEqual(ui.pendingOps, []);
  });

  test(`${language}: explicit confirm revokes only the intended other session once and ignores double submit`, async () => {
    const labels = messages[language];
    const pending = deferred();
    const calls = [];
    const ui = await loadUi(language, { sessions: sampleSessions(), total: 3, has_more: false }, {
      revokeSession: id => { calls.push(id); return pending.promise; },
    });
    const section = ui.document.querySelector('#account-sessions-section');
    const rows = section.querySelectorAll('li.session-row');
    const currentRow = rows[0];
    const targetRow = rows[1];
    click(ui, targetRow.querySelector('[data-command="session-revoke"]'));
    const confirm = targetRow.querySelector('[data-command="session-confirm-revoke"]');
    click(ui, confirm);

    assert.deepEqual(calls, [PASSKEY_ID]);
    assert.equal(targetRow.getAttribute('aria-busy'), 'true');
    const controls = targetRow.querySelectorAll('button');
    assert.ok(controls.length >= 2);
    assert.ok(controls.every(control => control.disabled === true));
    assert.equal(confirm.textContent, labels.sessionsRevoking);
    assert.equal(targetRow.querySelector('[data-command="session-revoke"]'), null);
    assert.equal(currentRow.querySelectorAll('button').length, 0);
    const otherButton = rows[2].querySelector('[data-command="session-revoke"]');
    assert.equal(otherButton.disabled, false);

    click(ui, confirm);
    click(ui, otherButton);
    click(ui, targetRow.querySelector('[data-command="session-keep"]'));
    assert.equal(runInContext('accountSessionsState.confirmation.id', ui.context), PASSKEY_ID);
    assert.equal(targetRow.getAttribute('aria-busy'), 'true');
    assert.deepEqual(calls, [PASSKEY_ID]);

    pending.resolve({ id: PASSKEY_ID, revoked_at: '2026-12-18T10:00:00.000Z' });
    await settle();
    assert.deepEqual(calls, [PASSKEY_ID]);
    assert.equal(section.querySelectorAll(`[data-session-id="${PASSKEY_ID}"]`).length, 0);
    assert.equal(section.querySelectorAll('.session-confirm').length, 0);
    assert.equal(section.querySelectorAll('[data-command="session-confirm-revoke"]').length, 0);
    assert.equal(section.querySelectorAll('[aria-busy="true"]').length, 0);
    assert.equal(section.querySelectorAll('li.session-row').length, 2);
    assertAccountSessionsIdle(ui);
    const status = section.querySelector('.account-sessions-status').textContent;
    assert.equal(status, labels.sessionsRevoked);
    assert.doesNotMatch(status, /wipe|wiped|deleted|eliminat|cancell/i);
    assert.equal(section.querySelector('.account-sessions-error').hidden, true);
    assert.equal(currentRow.querySelectorAll('button').length, 0);
    const next = section.querySelector('[data-command="session-revoke"]');
    assert.ok(next);
    assert.equal(next.dataset.id, SESSION_ID);
    assert.equal(ui.document.activeElement, next);
    assert.deepEqual(ui.guardCalls, []);
    assert.deepEqual(ui.pendingOps, []);
  });

  test(`${language}: revoking the last other session removes the row, focuses the heading and does not claim a remote wipe`, async () => {
    const labels = messages[language];
    let lists = 0;
    const calls = [];
    const data = { sessions: sampleSessions().slice(0, 2), total: 2, has_more: false };
    const ui = await loadUi(language, data, {
      listSessions: async () => { lists += 1; return data; },
      revokeSession: async id => { calls.push(id); return { id, revoked_at: '2026-12-18T10:00:00.000Z' }; },
    });
    const section = ui.document.querySelector('#account-sessions-section');
    click(ui, section.querySelectorAll('li.session-row')[1].querySelector('[data-command="session-revoke"]'));
    click(ui, section.querySelector('[data-command="session-confirm-revoke"]'));
    await settle();

    assert.deepEqual(calls, [PASSKEY_ID]);
    assert.equal(lists, 1, 'success uses the DELETE response without a hidden refresh or poll');
    assert.equal(section.querySelectorAll('li.session-row').length, 1);
    assert.equal(section.querySelectorAll(`[data-session-id="${PASSKEY_ID}"]`).length, 0);
    assert.equal(section.querySelectorAll('button').length, 1, 'only the header Refresh button remains');
    assert.equal(section.querySelectorAll('[data-command="session-confirm-revoke"], [aria-busy="true"]').length, 0);
    assert.equal(section.querySelector('.account-sessions-empty').textContent, labels.sessionsNoOthers);
    const status = section.querySelector('.account-sessions-status').textContent;
    assert.equal(status, labels.sessionsRevoked);
    assert.doesNotMatch(status, /wipe|wiped|deleted|eliminat|cancell/i);
    assert.equal(ui.document.activeElement, section.querySelector('#sessions-heading'));
    assertAccountSessionsIdle(ui);
    assert.deepEqual(ui.guardCalls, []);
    assert.deepEqual(ui.pendingOps, []);
  });

  test(`${language}: a generic missing-session 404 refreshes the authoritative list without claiming this request revoked it`, async () => {
    const labels = messages[language];
    let lists = 0;
    const calls = [];
    const initial = { sessions: sampleSessions(), total: 3, has_more: false };
    const refreshed = {
      sessions: sampleSessions().filter(row => row.id !== PASSKEY_ID), total: 2, has_more: false,
    };
    const ui = await loadUi(language, initial, {
      listSessions: async () => { lists += 1; return lists === 1 ? initial : refreshed; },
      revokeSession: async id => { calls.push(id); throw apiError('SESSION_NOT_FOUND', 404, 'Synthetic raw missing'); },
    });
    const section = ui.document.querySelector('#account-sessions-section');
    click(ui, section.querySelectorAll('li.session-row')[1].querySelector('[data-command="session-revoke"]'));
    click(ui, section.querySelector('[data-command="session-confirm-revoke"]'));
    await settle();

    assert.deepEqual(calls, [PASSKEY_ID]);
    assert.equal(lists, 2, 'only an authoritative refresh follows the refused revoke');
    assert.equal(section.querySelectorAll(`[data-session-id="${PASSKEY_ID}"]`).length, 0);
    assert.equal(section.querySelectorAll('li.session-row').length, 2);
    const status = section.querySelector('.account-sessions-status').textContent;
    assert.equal(status, labels.sessionsGone);
    assert.notEqual(status, labels.sessionsRevoked);
    assert.equal(section.querySelector('.account-sessions-error').hidden, true);
    assert.ok(!section.innerHTML.includes('Synthetic raw missing'));
    const next = section.querySelector('[data-command="session-revoke"]');
    assert.ok(next);
    assert.equal(next.dataset.id, SESSION_ID);
    assert.equal(ui.document.activeElement, next);
    assertAccountSessionsIdle(ui);
    assert.deepEqual(ui.guardCalls, []);
    assert.deepEqual(ui.pendingOps, []);
  });

  test(`${language}: failed revocation preserves the row and reports uncertainty instead of success`, async () => {
    const labels = messages[language];
    const calls = [];
    const ui = await loadUi(language, { sessions: sampleSessions(), total: 3, has_more: false }, {
      revokeSession: async id => { calls.push(id); throw apiError('SERVER_ERROR', 500, 'Synthetic raw <secret>'); },
    });
    const section = ui.document.querySelector('#account-sessions-section');
    click(ui, section.querySelectorAll('li.session-row')[1].querySelector('[data-command="session-revoke"]'));
    click(ui, section.querySelector('[data-command="session-confirm-revoke"]'));
    await settle();

    assert.deepEqual(calls, [PASSKEY_ID]);
    assert.equal(section.querySelectorAll('li.session-row').length, 3);
    const row = section.querySelector(`li.session-row[data-session-id="${PASSKEY_ID}"]`);
    assert.ok(row);
    assert.equal(row.getAttribute('aria-busy'), null);
    assert.equal(row.querySelector('.session-confirm'), null);
    const restored = row.querySelector('[data-command="session-revoke"]');
    assert.ok(restored);
    assert.equal(restored.dataset.id, PASSKEY_ID);
    assert.equal(restored.textContent, labels.sessionsRevoke);
    assert.equal(restored.disabled, false);
    const errorBox = section.querySelector('.account-sessions-error');
    assert.equal(errorBox.hidden, false);
    assert.equal(errorBox.textContent, labels.sessionsRevokeFailed);
    assert.match(errorBox.textContent, language === 'it' ? /ancora attiva/i : /may still be active/i);
    assert.equal(ui.document.activeElement, errorBox);
    assert.ok(!section.innerHTML.includes('Synthetic raw'));
    assert.equal(section.querySelector('.account-sessions-status').textContent, '');
    assertAccountSessionsIdle(ui);
    assert.deepEqual(ui.guardCalls, []);
    assert.deepEqual(ui.pendingOps, []);
  });

  test(`${language}: offline and reconnect paths never cache, queue or auto-fetch sessions`, async () => {
    const labels = messages[language];
    let lists = 0;
    const revokeCalls = [];
    const ui = createSessionUi({
      language,
      offline: true,
      listSessions: async () => { lists += 1; return { sessions: sampleSessions(), total: 3, has_more: false }; },
      revokeSession: async id => { revokeCalls.push(id); return { id, revoked_at: '2026-12-18T10:00:00.000Z' }; },
    });
    const section = mountSession(ui, { online: false });
    assert.equal(section.querySelector('.account-sessions-offline').textContent, labels.sessionsOffline);
    assert.equal(section.querySelectorAll('li.session-row').length, 0);
    assert.equal(section.querySelector('[data-command="sessions-refresh"]').disabled, true);
    assert.equal(await runInContext('loadAccountSessions()', ui.context), false);
    assert.equal(lists, 0);

    ui.context.offline = false;
    ui.context.navigator.onLine = true;
    runInContext('accountSessionsReconnected(accountSessionsSection())', ui.context);
    assert.equal(section.querySelector('.account-sessions-online-ready').textContent, labels.sessionsOnlineReady);
    assert.equal(section.querySelector('[data-command="sessions-refresh"]').disabled, false);
    assert.equal(lists, 0, 'reconnect only enables explicit refresh');
    click(ui, section.querySelector('.account-sessions-head [data-command="sessions-refresh"]'));
    await settle();
    assert.equal(lists, 1);
    assert.equal(section.querySelectorAll('li.session-row').length, 3);
    assert.equal(section.querySelectorAll('[data-command="session-revoke"]').length, 2);

    click(ui, section.querySelectorAll('[data-command="session-revoke"]')[0]);
    assert.ok(section.querySelector('.session-confirm'));
    ui.context.offline = true;
    ui.context.navigator.onLine = false;
    runInContext('showAccountSessionsOffline(accountSessionsSection())', ui.context);
    assert.equal(section.querySelector('.account-sessions-offline').textContent, labels.sessionsOffline);
    assert.equal(section.querySelectorAll('li.session-row').length, 0);
    assert.equal(section.querySelector('.session-confirm'), null);
    assert.equal(section.querySelector('[data-command="sessions-refresh"]').disabled, true);
    assert.equal(runInContext('accountSessionsState.entries.size', ui.context), 0);
    assert.equal(runInContext('accountSessionsState.confirmation', ui.context), null);
    assertAccountSessionsIdle(ui);
    assert.deepEqual(revokeCalls, []);
    assert.deepEqual(ui.guardCalls, []);
    assert.deepEqual(ui.pendingOps, []);
  });
}

test('own-session UI adds no polling, background listeners, offline cache or local purge/401 handling', () => {
  assert.doesNotMatch(sessionBlock, /\bset(?:Interval|Timeout)\s*\(/);
  assert.doesNotMatch(sessionBlock, /addEventListener\s*\(/);
  assert.doesNotMatch(sessionBlock, /localStorage|sessionStorage|indexedDB|caches\b/);
  assert.doesNotMatch(sessionBlock, /clearSession|purgeScope|discardScope|quarantine|pendingOps|syncQueue|accountLock/);
  assert.doesNotMatch(sessionBlock, /onUnauthorized|sessionExpiredNotice/);
});
