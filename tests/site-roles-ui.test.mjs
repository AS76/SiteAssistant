import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createContext, runInContext } from 'node:vm';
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
const mutationCommands = ['site-role-assign', 'site-role-correct', 'site-role-revoke', 'site-role-override'];

function ui(language = 'it') {
  const missingKeys = [];
  const context = createContext({
    language, siteId: 'site-1', view: 'sites', offline: false,
    state: { memberAccess: { 'site-1': { members: [
      { user_id: 'user-1', name: 'Synthetic owner', email: 'owner@example.invalid', role: 'owner', modules: {} },
      { user_id: 'user-2', name: 'Synthetic <Member>', email: 'member&2@example.invalid', role: 'viewer', modules: {} },
    ] } } },
    ownerModules: { logistics: true, workforce_names: true, workforce_presence: true, registry: true },
    validDate, formatDateInput, parseDateInput, navGroups, visibleModules, today,
    t(key) {
      if (!Object.hasOwn(messages[context.language], key)) missingKeys.push(key);
      return messages[context.language][key] ?? key;
    },
    errorMessage: error => messages[context.language][error.message] ?? error.message,
    document: { addEventListener() {} },
    $: () => null,
  });
  context.fixture = structuredClone(rolesData);
  for (const [start, end] of [
    ['const esc =', 'let session ='], ['const dateLabel =', 'const paths ='],
    ['const badge =', 'function toast('], ['const role =', 'const moduleResources ='],
    ['const SITE_ROLE_KEYS', 'function filteredTasks()'],
  ]) runInContext(fragment(start, end), context);
  const run = code => runInContext(code, context);
  run('siteRolesCache.set(siteId, { pending: false, data: fixture, error: null })');
  return { context, run, missingKeys, html: () => run('siteRolesContent(siteId)') };
}

const commandsOf = html => [...html.matchAll(/data-command="([^"]+)"/g)].map(match => match[1]);
const headersOf = html => [...html.matchAll(/<th scope="col">([^<]*)<\/th>/g)].map(match => match[1]);

for (const language of ['it', 'en']) {
  test(`${language}: the panel is read-only, escaped and explains the shadow mode`, () => {
    const screen = ui(language), labels = messages[language], html = screen.html();
    assert.ok(html.includes(labels.siteRolesTitle));
    assert.ok(html.includes(labels.siteRolesHint));
    assert.ok(html.includes(labels.siteRolesShadowNotice));
    assert.match(html, /<p class="note" role="note">/);
    assert.ok(html.includes('Synthetic &lt;Member&gt; · member&amp;2@example.invalid'));
    assert.ok(!html.includes('Synthetic <Member>'));
    assert.match(html, /<code>supervisor<\/code>/);
    assert.ok(html.includes(labels.siteRoleValidity));
    assert.deepEqual(headersOf(html), [labels.accessMember, labels.siteRoleKey, labels.siteRoleValidity, labels.status]);
    assert.deepEqual(screen.missingKeys, []);
  });

  test(`${language}: badges only describe the shadow registration`, () => {
    const screen = ui(language), labels = messages[language];
    assert.ok(screen.html().includes(`<span class="badge">${labels.siteRoleNotActive}</span>`));
    screen.run("fixture.assignments[0].role_key = 'viewer'");
    assert.ok(screen.html().includes(`<span class="badge">${labels.siteRoleActive}</span>`));
    assert.notEqual(labels.siteRoleActive, labels.siteRoleNotActive);
    screen.run('fixture.assignments[0].valid_to = null');
    assert.ok(screen.html().includes(labels.siteRoleNoExpiry));
    assert.deepEqual(screen.missingKeys, []);
  });
}

test('the panel renders no mutation affordance and no role command attribute', () => {
  const screen = ui(), html = screen.html(), labels = messages.it;
  for (const command of mutationCommands) assert.ok(!html.includes(`data-command="${command}"`), command);
  for (const label of ['siteRoleAssign', 'siteRoleCorrect', 'siteRoleRevoke', 'siteRoleOverride', 'siteRoleActions']) {
    assert.ok(!html.includes(labels[label]), label);
  }
  assert.ok(!html.includes('data-id='));
  assert.ok(!html.includes('data-user='));
  assert.ok(!html.includes('heading-actions'));
  assert.ok(!html.includes('form-actions'));
  assert.deepEqual(commandsOf(html), []);
});

test('the shadow notice sits between the hint and the assignments table', () => {
  const html = ui().html(), labels = messages.it;
  const hint = html.indexOf(labels.siteRolesHint);
  const notice = html.indexOf(labels.siteRolesShadowNotice);
  const table = html.indexOf('<table>');
  assert.ok(hint >= 0 && notice > hint && table > notice);
});

test('empty, loading and error states keep the shadow notice and expose no mutation', () => {
  const screen = ui(), labels = messages.it;
  screen.run('fixture.assignments = []');
  const empty = screen.html();
  assert.ok(empty.includes(labels.siteRolesShadowNotice));
  assert.ok(empty.includes(labels.siteRoleEmpty));
  assert.ok(!empty.includes('<table>'));
  assert.deepEqual(commandsOf(empty), []);

  screen.run('siteRolesCache.set(siteId, { pending: true, data: null, error: null })');
  const loading = screen.html();
  assert.ok(loading.includes(labels.siteRolesShadowNotice));
  assert.deepEqual(commandsOf(loading), []);

  screen.run('siteRolesCache.set(siteId, { pending: false, data: null, error: new Error("offline") })');
  const failed = screen.html();
  assert.ok(failed.includes(labels.siteRolesShadowNotice));
  assert.deepEqual(commandsOf(failed), ['site-roles-retry']);
  assert.deepEqual(screen.missingKeys, []);
});

test('the mutation handlers survive for the enforcement slice without a markup entry point', () => {
  for (const declaration of [
    'function showSiteRoleForm(', 'function showSiteRoleCorrection(', 'function showSiteRoleRevoke(',
    'function showSiteRoleOverride(', 'async function submitSiteRole(',
  ]) assert.ok(source.includes(declaration), declaration);
  for (const command of mutationCommands) assert.ok(source.includes(`'${command}':`), command);
  for (const label of ['siteRoleAssign', 'siteRoleCorrect', 'siteRoleRevoke', 'siteRoleOverride']) {
    assert.ok(!source.includes(`button('${label}'`), label);
  }
  assert.deepEqual(commandsOf(ui().html()), []);
});

test('Italian and English role labels have key parity', () => {
  assert.deepEqual(Object.keys(messages.it).sort(), Object.keys(messages.en).sort());
  for (const key of Object.keys(messages.it).filter(key => key.startsWith('siteRole'))) {
    assert.equal(typeof messages.it[key], 'string', key);
    assert.equal(typeof messages.en[key], 'string', key);
  }
});
