import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createContext, runInContext } from 'node:vm';
import { createApi } from '../app/api.mjs';
import { formatDateInput, parseDateInput, validDate, navGroups, visibleModules, today } from '../app/domain.mjs';
import { messages } from '../app/i18n.mjs';

const source = await readFile(new URL('../app/app.mjs', import.meta.url), 'utf8');
function fragment(start, end) {
  const from = source.indexOf(start), to = source.indexOf(end, from);
  assert.ok(from >= 0 && to > from, start);
  return source.slice(from, to);
}

const assignment = {
  id: 'assignment-1', site_id: 'site-1', user_id: 'user-2', role_key: 'supervisor',
  valid_from: '2026-01-01T08:09:10.123Z', valid_to: '2027-01-01T17:18:19.456Z', revoked_at: null,
};
const rolesData = { assignments: [assignment], history: [assignment], role_templates: [] };
const approvedRoles = ['owner', 'editor', 'verifier', 'viewer', 'demo_user'];

function makeForm(id, values, { recordId, allowed } = {}) {
  const elements = Object.fromEntries(Object.entries(values).map(([name, value]) => [name, { name, value }]));
  if (allowed !== undefined) elements.allowed = { name: 'allowed', value: allowed ? 'on' : '', checked: allowed };
  const error = { hidden: true, textContent: '', focus() { this.focused = true; } };
  const submit = { disabled: false };
  return {
    id, elements, isConnected: true, dataset: { site: 'site-1', ...(recordId ? { id: recordId } : {}) },
    querySelector(selector) { return selector === '.form-error' ? error : selector === '[type=submit]' ? submit : null; },
    querySelectorAll() { return []; },
  };
}

function ui(language = 'it') {
  const requests = [], dialogs = [], notifications = [], listeners = {}, missingKeys = [];
  const api = createApi({ baseUrl: 'https://api.example.invalid', fresh: true, fetchImpl: async (url, options) => {
    requests.push({ url, options });
    if (!options.method) return Response.json(rolesData);
    const body = JSON.parse(options.body);
    return Response.json({ id: 'saved-1', ...body, role_key: body.role_key ?? body.role ?? 'supervisor' }, { status: 201 });
  } });
  const context = createContext({
    language, siteId: 'site-1', view: 'sites', offline: false, modalVersion: 0,
    session: { user: { id: 'user-1' }, roles: [{ site_id: 'site-1', role: 'owner' }] },
    state: { memberAccess: { 'site-1': { members: [
      { user_id: 'user-1', name: 'Synthetic owner', email: 'owner@example.invalid', role: 'owner', modules: {} },
      { user_id: 'user-2', name: 'Synthetic <Member>', email: 'member&2@example.invalid', role: 'viewer', modules: {} },
    ] } } },
    ownerModules: { logistics: true, workforce_names: true, workforce_presence: true, registry: true },
    validDate, formatDateInput, parseDateInput, navGroups, visibleModules, today, api, freshApi: api,
    t(key) {
      if (!Object.hasOwn(messages[context.language], key)) missingKeys.push(key);
      return messages[context.language][key] ?? key;
    },
    errorMessage: error => messages[context.language][error.message] ?? error.message,
    showModal(title, html) { context.modalVersion++; dialogs.push({ title, html }); },
    closeModal() { context.modalVersion++; },
    toast: message => notifications.push(message),
    formError(form, error) {
      const target = form.querySelector('.form-error');
      target.textContent = messages[context.language][error.message] ?? error.message;
      target.hidden = false; target.focus();
    },
    FormData: class { constructor(form) { return Object.values(form.elements).map(control => [control.name, control.value]); } },
    document: { addEventListener(type, callback) { listeners[type] = callback; } },
    $: () => null,
  });
  context.fixture = structuredClone(rolesData);
  for (const [start, end] of [
    ['const esc =', 'let session ='], ['const dateLabel =', 'const paths ='],
    ['const badge =', 'function toast('], ['const role =', 'const moduleResources ='],
    ['const SITE_ROLE_KEYS', 'function filteredTasks()'], ['function field(', 'function formError('],
    ["document.addEventListener('submit',", "$('#modal').addEventListener('cancel'"],
  ]) runInContext(fragment(start, end), context);
  const run = code => runInContext(code, context);
  run('siteRolesCache.set(siteId, { pending: false, data: fixture, error: null })');
  return {
    context, run, requests, dialogs, notifications, missingKeys,
    html: () => run('siteRolesContent(siteId)'),
    submit: form => listeners.submit({ target: form, preventDefault() {} }),
  };
}

for (const language of ['it', 'en']) {
  test(`${language}: specialist roles render escaped read-only rows with a not-yet-active label`, () => {
    const screen = ui(language), labels = messages[language], html = screen.html();
    assert.ok(html.includes(labels.siteRolesTitle));
    assert.ok(html.includes('Synthetic &lt;Member&gt; · member&amp;2@example.invalid'));
    assert.ok(!html.includes('Synthetic <Member>'));
    assert.match(html, /<code>supervisor<\/code>/);
    assert.ok(html.includes(labels.siteRoleNotActive));
    assert.ok(html.includes(labels.siteRoleValidity));
    for (const command of ['site-role-correct', 'site-role-revoke', 'site-role-override']) assert.ok(!html.includes(`data-command="${command}"`));
    assert.ok(!html.includes('data-id="assignment-1"'));
    screen.run("fixture.assignments[0].valid_to = null");
    assert.ok(screen.html().includes(labels.siteRoleNoExpiry));
    assert.deepEqual(screen.missingKeys, []);
  });
}

test('role forms expose exactly the five legacy keys and accessible field order', () => {
  const screen = ui();
  screen.run('showSiteRoleForm()');
  const html = screen.dialogs.at(-1).html;
  const roleSelect = html.match(/<select name="role_key"[^>]*>([\s\S]*?)<\/select>/)[1];
  assert.deepEqual([...roleSelect.matchAll(/<option value="([^"]+)"/g)].map(match => match[1]).filter(Boolean), approvedRoles);
  for (const name of ['user_id', 'role_key', 'valid_from', 'valid_to', 'reason']) {
    assert.ok(html.includes(`for="field-${name}"`), name);
    assert.match(html, new RegExp(`(?:name|id)="(?:field-)?${name}"`));
  }
  assert.ok(html.indexOf('name="user_id"') < html.indexOf('name="role_key"'));
  assert.ok(html.indexOf('name="role_key"') < html.indexOf('name="valid_from"'));
  assert.ok(html.indexOf('name="valid_from"') < html.indexOf('name="valid_to"'));
  assert.ok(html.indexOf('name="valid_to"') < html.indexOf('name="reason"'));
  assert.doesNotMatch(roleSelect, /site_manager|supervisor|quality|worker/);

  screen.run('fixture.assignments[0].role_key = "viewer"');
  screen.run('showSiteRoleCorrection("assignment-1")');
  const correction = screen.dialogs.at(-1).html;
  assert.match(correction, /<option value="viewer" selected>/);
  assert.ok(correction.includes(`name="valid_from" id="field-valid_from" required type="text" value="${assignment.valid_from}"`));
  assert.match(correction, new RegExp(`name="valid_to" id="field-valid_to"\\s+type="text" value="${assignment.valid_to}"`));
  assert.ok(!correction.includes(`value="${assignment.valid_from.slice(0, 10)}"`));
  assert.match(correction, /name="reason" id="field-reason" required/);
  screen.run('showSiteRoleRevoke("assignment-1")');
  assert.match(screen.dialogs.at(-1).html, /name="reason" id="field-reason" required/);

  screen.run('showSiteRoleOverride("user-2")');
  const override = screen.dialogs.at(-1).html;
  assert.match(override, /<label class="view-checkbox" for="site-role-override-allowed"><input id="site-role-override-allowed" name="allowed" type="checkbox" role="switch"[^>]*checked>/);
  assert.match(override, /aria-describedby="site-role-override-allowed-hint"/);
  assert.match(override, /name="valid_to"/);
  assert.match(override, /name="reason" id="field-reason" required/);
  assert.deepEqual(screen.missingKeys, []);
});

test('correction forms retain and accept legacy assignment roles', async () => {
  for (const legacyRole of ['editor', 'verifier', 'demo_user']) {
    const screen = ui();
    screen.run(`fixture.assignments[0].role_key = ${JSON.stringify(legacyRole)}`);
    screen.run('showSiteRoleCorrection("assignment-1")');
    const html = screen.dialogs.at(-1).html;
    const roleSelect = html.match(/<select name="role_key"[^>]*>([\s\S]*?)<\/select>/)[1];
    assert.deepEqual([...roleSelect.matchAll(/<option value="([^"]+)"/g)].map(match => match[1]), approvedRoles);
    assert.match(roleSelect, new RegExp(`<option value="${legacyRole}" selected>`));
    const form = makeForm('site-role-correct-form', {
      role_key: legacyRole, valid_from: assignment.valid_from, valid_to: assignment.valid_to, reason: 'Legacy correction',
    }, { recordId: 'assignment-1' });
    await screen.submit(form);
    assert.deepEqual(JSON.parse(screen.requests[0].options.body), {
      role: legacyRole, valid_from: assignment.valid_from, valid_to: assignment.valid_to, reason: 'Legacy correction',
    });
  }
});

test('assign, correct, revoke and module override use the slice 2 contracts and reload active roles', async () => {
  const cases = [
    {
      open: 'showSiteRoleForm()', id: 'site-role-form',
      values: { user_id: 'user-2', role_key: 'viewer', valid_from: '2026-02-01', valid_to: '2026-12-31', reason: ' Synthetic assignment ' },
      path: '/api/sites/site-1/roles',
      body: { user_id: 'user-2', role_key: 'viewer', valid_from: '2026-02-01', valid_to: '2026-12-31', reason: 'Synthetic assignment' },
      message: 'siteRoleAssigned',
    },
    {
      open: 'showSiteRoleCorrection("assignment-1")', id: 'site-role-correct-form', recordId: 'assignment-1',
      values: { role_key: 'editor', valid_from: assignment.valid_from, valid_to: assignment.valid_to, reason: ' Synthetic correction ' },
      path: '/api/sites/site-1/roles/assignment-1/correct',
      body: { role: 'editor', valid_from: assignment.valid_from, valid_to: assignment.valid_to, reason: 'Synthetic correction' },
      message: 'siteRoleCorrected',
    },
    {
      open: 'showSiteRoleRevoke("assignment-1")', id: 'site-role-revoke-form', recordId: 'assignment-1',
      values: { reason: ' Synthetic revocation ' }, path: '/api/sites/site-1/roles/assignment-1/revoke',
      body: { reason: 'Synthetic revocation' }, message: 'siteRoleRevoked',
    },
    {
      open: 'showSiteRoleOverride("user-2")', id: 'site-role-override-form', allowed: false,
      values: { user_id: 'user-2', module: 'workforce_names', valid_from: '2026-02-01', valid_to: '2026-03-01', reason: ' Synthetic override ' },
      path: '/api/sites/site-1/overrides',
      body: { user_id: 'user-2', module: 'workforce_names', action: 'read', allowed: false, valid_from: '2026-02-01', valid_to: '2026-03-01', reason: 'Synthetic override' },
      message: 'siteRoleOverrideSaved',
    },
  ];
  for (const item of cases) {
    const screen = ui();
    screen.run('fixture.assignments[0].role_key = "viewer"');
    screen.run(item.open);
    const form = makeForm(item.id, item.values, item);
    await screen.submit(form);
    assert.equal(screen.requests.length, 2, item.id);
    const [write, reload] = screen.requests;
    assert.equal(write.url, `https://api.example.invalid${item.path}`);
    assert.equal(write.options.method, 'POST');
    assert.equal(write.options.credentials, 'include');
    assert.deepEqual(JSON.parse(write.options.body), item.body);
    assert.equal(reload.url, 'https://api.example.invalid/api/sites/site-1/roles');
    assert.equal(reload.options.method, undefined);
    assert.deepEqual(screen.notifications, [messages.it[item.message]]);
    assert.equal(form.dataset.saving, undefined);
    assert.equal(form.querySelector('[type=submit]').disabled, false);
  }
});

test('a missing reason is localized inline without an API write', async () => {
  const screen = ui();
  screen.run('fixture.assignments[0].role_key = "viewer"');
  screen.run('showSiteRoleRevoke("assignment-1")');
  const form = makeForm('site-role-revoke-form', { reason: '   ' }, { recordId: 'assignment-1' });
  await screen.submit(form);
  assert.equal(screen.requests.length, 0);
  assert.equal(form.querySelector('.form-error').hidden, false);
  assert.equal(form.querySelector('.form-error').textContent, messages.it.reasonRequired);
  assert.equal(form.querySelector('.form-error').focused, true);
  assert.deepEqual(screen.notifications, []);
});

test('Italian and English role labels have key parity', () => {
  assert.deepEqual(Object.keys(messages.it).sort(), Object.keys(messages.en).sort());
  for (const key of Object.keys(messages.it).filter(key => key.startsWith('siteRole'))) {
    assert.equal(typeof messages.it[key], 'string', key);
    assert.equal(typeof messages.en[key], 'string', key);
  }
});
