// Characterization baseline of the module separation (G1 perimeter: core
// operational modules plus optional modules).
//
// These tests pin the CURRENT behavior for the presets (minimal, standard,
// full) and for a single module disabled, over a fixed probe list of endpoints
// and areas. They are characterization tests: the expectations will be
// updated in the S2–S5 slices.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createServer } from '../server/http.mjs';
import { createSite, createTask, updateSiteAssistant } from '../server/repository.mjs';
import { saveModuleAccess, MODULES, moduleAllowed, excludedModules } from '../server/module-access.mjs';
import { navHubs } from '../app/domain.mjs';
import { chat } from '../server/assistant.mjs';
import { authFixture, requestListener } from './helpers/auth.mjs';
import { openTestDb } from './helpers/db.mjs';
import { governanceFor, governancePrivacyConfig, authorizationAck } from './helpers/assistant-governance.mjs';

// The probe list: endpoint/area under characterization. Each probe is blocked
// (HTTP 403) exactly when one of its gate modules is not granted to the
// requesting member; see GATES below.
const PROBES = [
  ['dashboard', site => `/api/dashboard?site_id=${site.id}`],
  ['report', site => `/api/report?site_id=${site.id}`],
  ['reporting/overview', () => '/api/reporting/overview'],
  ['exceptions (site)', site => `/api/exceptions?site_id=${site.id}`],
  ['tasks', site => `/api/tasks?site_id=${site.id}`],
  ['diary', site => `/api/diary?site_id=${site.id}`],
  ['deviations', site => `/api/deviations?site_id=${site.id}`],
  ['progress', site => `/api/site-progress?site_id=${site.id}`],
  ['bookings', site => `/api/time-bookings?site_id=${site.id}`],
  ['wbs', site => `/api/wbs?site_id=${site.id}`],
  ['impacts', site => `/api/cost-impacts?site_id=${site.id}`],
  ['tools', site => `/api/tools?site_id=${site.id}`],
  ['documents', site => `/api/documents?site_id=${site.id}`],
  ['attachments (site)', site => `/api/attachments?site_id=${site.id}`],
  ['attachments (task)', site => `/api/attachments?site_id=${site.id}&entity_type=task`],
  ['views (module=tasks)', site => `/api/views?site_id=${site.id}&module=tasks`],
];

// The modules each probe requires. A probe answers 200 only when every gate
// module is granted; otherwise the route answers 403 MODULE_FORBIDDEN.
// The dashboard core is the always-on site family: the optional impacts
// module no longer gates the dashboard (S2), so only the impacts probe
// itself is gated by it.
const GATES = {
  dashboard: ['overview', 'deviations', 'progress', 'bookings', 'wbs'],
  report: ['overview', 'deviations', 'progress', 'bookings', 'wbs'],
  'reporting/overview': ['reporting'],
  'exceptions (site)': [],
  tasks: ['tasks'],
  diary: ['diary'],
  deviations: ['deviations'],
  progress: ['progress'],
  bookings: ['bookings', 'workforce_names'],
  wbs: ['wbs'],
  impacts: ['impacts'],
  tools: ['tools'],
  // S4-I2: the documents list is Core consultation (emitted documents only),
  // so no module gates it; the strict module gates Document Control writes
  // and correspondence, pinned by tests/documents.test.mjs.
  documents: [],
  'attachments (site)': [],
  'attachments (task)': ['tasks'],
  'views (module=tasks)': ['tasks'],
};

// The expected status maps are the baseline; S2 updated the dashboard
// expectations (the optional impacts module no longer gates the dashboard).
const PRESET_EXPECTED = {
  minimal: {
    dashboard: 403, report: 403, 'reporting/overview': 403, 'exceptions (site)': 200,
    tasks: 200, diary: 200, deviations: 403, progress: 403, bookings: 403, wbs: 403,
    impacts: 403, tools: 403, documents: 200, 'attachments (site)': 200, 'attachments (task)': 200,
    'views (module=tasks)': 200,
  },
  standard: {
    dashboard: 200, report: 200, 'reporting/overview': 200, 'exceptions (site)': 200,
    tasks: 200, diary: 200, deviations: 200, progress: 200, bookings: 403, wbs: 200,
    impacts: 200, tools: 200, documents: 200, 'attachments (site)': 200, 'attachments (task)': 200,
    'views (module=tasks)': 200,
  },
  full: Object.fromEntries(PROBES.map(([name]) => [name, 200])),
};

// The modules a single-module denial can target: overview and sites are
// always allowed and cannot be denied.
// S5: the excluded module can no longer receive member-access rows at all, so
// it leaves the single-module-disabled matrix; its always-403 behavior is
// pinned by tests/hse-exclusion.test.mjs.
const DENIABLE_MODULES = MODULES.filter(module => module !== 'overview' && module !== 'sites' && !excludedModules.has(module));

async function baselineContext(t) {
  const { db, close } = await openTestDb();
  t.after(close);
  const auth = await authFixture(db);
  const request = requestListener(createServer(db));
  return { db, auth, request };
}

async function baselineSite(context, preset) {
  const site = await createSite(context.db, { code: randomUUID(), name: 'Synthetic baseline site' },
    { modulePreset: preset });
  for (const role of ['owner', 'editor', 'viewer']) {
    await context.db.run('INSERT INTO site_members VALUES (?, ?, ?)', site.id, context.auth.users[role].id, role);
  }
  return site;
}

// One task and one attachment bound to the task: the attachment follows the
// tasks module.
async function baselineData(context, site) {
  const task = await createTask(context.db, { siteId: site.id, title: 'Synthetic task',
    executor: 'Executor A', verifier: 'Reviewer B' });
  const attachmentId = randomUUID();
  await context.db.run(`INSERT INTO attachments (id, site_id, entity_type, entity_id, filename, mime, size, content_sha256,
    storage_locator, manifest_version, uploaded_by, created_at) VALUES (?, ?, 'task', ?, 'synthetic.pdf',
    'application/pdf', 1, ?, 'synthetic-key', 'v1', ?, ?)`,
    attachmentId, site.id, task.id, '0'.repeat(64), context.auth.users.owner.id, '2026-01-15T00:00:00.000Z');
  return { task, attachmentId };
}

async function probeMatrix(context, site) {
  const matrix = {};
  for (const [name, build] of PROBES) {
    const response = await context.request(build(site), { cookie: context.auth.cookies.editor });
    matrix[name] = response.status;
  }
  return matrix;
}

test('module separation baseline: preset matrix (minimal, standard, full)', async t => {
  for (const preset of ['minimal', 'standard', 'full']) {
    await t.test(`preset ${preset}`, async () => {
      const context = await baselineContext(t);
      const site = await baselineSite(context, preset);
      await baselineData(context, site);
      assert.deepEqual(await probeMatrix(context, site), PRESET_EXPECTED[preset]);
    });
  }
});

test('module separation baseline: single module disabled', async t => {
  for (const module of DENIABLE_MODULES) {
    await t.test(`disabled ${module}`, async () => {
      const context = await baselineContext(t);
      const site = await baselineSite(context, 'full');
      await baselineData(context, site);
      await saveModuleAccess(context.db, { siteId: site.id, memberId: context.auth.users.editor.id,
        module, allowed: false }, context.auth.users.owner);
      const matrix = await probeMatrix(context, site);
      const expected = Object.fromEntries(PROBES.map(([name]) =>
        [name, GATES[name].some(required => required === module) ? 403 : 200]));
      assert.deepEqual(matrix, expected);
    });
  }
});

test('minimal cases: dashboard, report, reporting/overview and exceptions under the minimal preset', async t => {
  const context = await baselineContext(t);
  const site = await baselineSite(context, 'minimal');
  await baselineData(context, site);
  const read = async path => context.request(path, { cookie: context.auth.cookies.editor });
  // The core endpoints of the dashboard/report family require modules the minimal
  // preset does not grant (deviations, progress, bookings, wbs and the
  // reporting scope), so they answer 403 MODULE_FORBIDDEN. The optional impacts
  // module is not required by the dashboard or the report (S2).
  for (const path of [`/api/dashboard?site_id=${site.id}`, `/api/report?site_id=${site.id}`, '/api/reporting/overview']) {
    const response = await read(path);
    assert.equal(response.status, 403);
    assert.equal(response.body.code, 'MODULE_FORBIDDEN');
  }
  // The exceptions area has no module gate: it stays reachable.
  const exceptions = await read(`/api/exceptions?site_id=${site.id}`);
  assert.equal(exceptions.status, 200);
  // S4-I1: under minimal (quality off) the quality rule sections and their
  // coverage entries are absent, while the task rules stay.
  const qualityRules = ['ncr_open_overdue', 'wir_pending_inspection', 'itp_hold_blocking', 'punch_blocking_open'];
  for (const id of qualityRules) {
    assert.ok(!exceptions.body.rules.some(rule => rule.id === id), id);
    assert.ok(!exceptions.body.coverage.rules.some(rule => rule.id === id), `coverage ${id}`);
  }
  assert.ok(exceptions.body.rules.some(rule => rule.id === 'task_overdue'));
});

test('dashboard and report run without the optional impacts module', async t => {
  const context = await baselineContext(t);
  const site = await baselineSite(context, 'full');
  await baselineData(context, site);
  // Deny only impacts for the editor: the core modules stay granted, and
  // cost impact rows exist but must not be read by the dashboard.
  await saveModuleAccess(context.db, { siteId: site.id, memberId: context.auth.users.editor.id,
    module: 'impacts', allowed: false }, context.auth.users.owner);
  for (const id of [randomUUID(), randomUUID()]) {
    await context.db.run(`INSERT INTO cost_impacts (id, site_id, title, status, created_by, created_at)
      VALUES (?, ?, 'Synthetic impact', 'open', ?, '2026-01-01T00:00:00.000Z')`, id, site.id, context.auth.users.owner.id);
  }
  const read = async path => context.request(path, { cookie: context.auth.cookies.editor });
  // The dashboard answers 200 without the claims section: no error and no invented data.
  const dash = await read(`/api/dashboard?site_id=${site.id}`);
  assert.equal(dash.status, 200);
  assert.equal(dash.body.claims, null);
  assert.ok(Array.isArray(dash.body.progress));
  assert.ok(Array.isArray(dash.body.deviations));
  assert.equal((await read(`/api/cost-impacts?site_id=${site.id}`)).status, 403);
  // The report does not require impacts and has no claims section.
  const report = await read(`/api/report?site_id=${site.id}`);
  assert.equal(report.status, 200);
  assert.equal(report.body.claims, undefined);
  // With impacts granted again the claims section is present, same as today.
  await saveModuleAccess(context.db, { siteId: site.id, memberId: context.auth.users.editor.id,
    module: 'impacts', allowed: true }, context.auth.users.owner);
  const withClaims = await read(`/api/dashboard?site_id=${site.id}`);
  assert.equal(withClaims.status, 200);
  assert.deepEqual(withClaims.body.claims.coverage, {
    claimed: { known: 0, total: 2 }, settled: { known: 0, total: 2 }, open: { known: 0, total: 2 },
  });
  assert.equal(withClaims.body.claims.claimed, null);
  assert.equal(withClaims.body.claims.settled, null);
  assert.equal(withClaims.body.claims.open, null);
});

test('attachments follow the parent module', async t => {
  // With the tasks module granted the task attachment is listed; with tasks
  // denied it disappears from the site list and the entity-filtered list is 403.
  const context = await baselineContext(t);
  const site = await baselineSite(context, 'full');
  const data = await baselineData(context, site);
  const listed = await context.request(`/api/attachments?site_id=${site.id}`, { cookie: context.auth.cookies.editor });
  assert.equal(listed.status, 200);
  assert.ok(listed.body.some(attachment => attachment.id === data.attachmentId));
  const byTask = await context.request(`/api/attachments?site_id=${site.id}&entity_type=task`, { cookie: context.auth.cookies.editor });
  assert.equal(byTask.status, 200);
  assert.ok(byTask.body.some(attachment => attachment.id === data.attachmentId));
  await saveModuleAccess(context.db, { siteId: site.id, memberId: context.auth.users.editor.id,
    module: 'tasks', allowed: false }, context.auth.users.owner);
  const hidden = await context.request(`/api/attachments?site_id=${site.id}`, { cookie: context.auth.cookies.editor });
  assert.equal(hidden.status, 200);
  assert.equal(hidden.body.some(attachment => attachment.id === data.attachmentId), false);
  const blocked = await context.request(`/api/attachments?site_id=${site.id}&entity_type=task`, { cookie: context.auth.cookies.editor });
  assert.equal(blocked.status, 403);
  assert.equal(blocked.body.code, 'MODULE_FORBIDDEN');
});

test('saved views follow the module of the view row (S3 change)', async t => {
  // A view belongs to the module named in its row: the list, the create and
  // the edit/delete paths require that module.
  const context = await baselineContext(t);
  const site = await baselineSite(context, 'full');
  const payload = { filters: {}, sort: {}, columns: [] };
  const createView = body => context.request('/api/views', { method: 'POST', cookie: context.auth.cookies.editor, body });
  const readView = path => context.request(path, { cookie: context.auth.cookies.editor });
  const tasksView = await createView({ site_id: site.id, module: 'tasks', name: 'Tasks view', payload });
  assert.equal(tasksView.status, 201);
  const deviationsView = await createView({ site_id: site.id, module: 'deviations', name: 'Deviations view', payload });
  assert.equal(deviationsView.status, 201);
  const tasksListed = await readView(`/api/views?site_id=${site.id}&module=tasks`);
  assert.equal(tasksListed.status, 200);
  assert.deepEqual(tasksListed.body.map(view => view.name), ['Tasks view']);
  // Deny the tasks module for the editor.
  await saveModuleAccess(context.db, { siteId: site.id, memberId: context.auth.users.editor.id,
    module: 'tasks', allowed: false }, context.auth.users.owner);
  const blockedList = await readView(`/api/views?site_id=${site.id}&module=tasks`);
  assert.equal(blockedList.status, 403);
  assert.equal(blockedList.body.code, 'MODULE_FORBIDDEN');
  const blockedCreate = await createView({ site_id: site.id, module: 'tasks', name: 'New tasks view', payload });
  assert.equal(blockedCreate.status, 403);
  assert.equal(blockedCreate.body.code, 'MODULE_FORBIDDEN');
  const patched = await context.request(`/api/views/${tasksView.body.id}`, { method: 'PATCH', cookie: context.auth.cookies.editor, body: { name: 'Renamed' } });
  assert.equal(patched.status, 403);
  assert.equal(patched.body.code, 'MODULE_FORBIDDEN');
  const removed = await context.request(`/api/views/${tasksView.body.id}`, { method: 'DELETE', cookie: context.auth.cookies.editor });
  assert.equal(removed.status, 403);
  assert.equal(removed.body.code, 'MODULE_FORBIDDEN');
  // The owner keeps every module.
  const ownerList = await context.request(`/api/views?site_id=${site.id}&module=tasks`, { cookie: context.auth.cookies.owner });
  assert.equal(ownerList.status, 200);
  assert.deepEqual(ownerList.body.map(view => view.name), ['Tasks view']);
  // The deviations view is still listed for its own module.
  const devListed = await readView(`/api/views?site_id=${site.id}&module=deviations`);
  assert.equal(devListed.status, 200);
  assert.deepEqual(devListed.body.map(view => view.name), ['Deviations view']);
  // A viewer cannot create (write roles) even with the module granted.
  const viewerCreate = await context.request('/api/views', { method: 'POST', cookie: context.auth.cookies.viewer,
    body: { site_id: site.id, module: 'tasks', name: 'Viewer view', payload } });
  assert.equal(viewerCreate.status, 403);
  assert.equal(viewerCreate.body.code, 'VIEW_FORBIDDEN');
});

test('saved views under the minimal preset follow the granted modules', async t => {
  const context = await baselineContext(t);
  const site = await baselineSite(context, 'minimal');
  const otherSite = await createSite(context.db, { code: randomUUID(), name: 'Synthetic other site' });
  const payload = { filters: {}, sort: {}, columns: [] };
  const createView = body => context.request('/api/views', { method: 'POST', cookie: context.auth.cookies.editor, body });
  const readView = path => context.request(path, { cookie: context.auth.cookies.editor });
  // deviations is not granted by the minimal preset.
  const blockedCreate = await createView({ site_id: site.id, module: 'deviations', name: 'Deviations view', payload });
  assert.equal(blockedCreate.status, 403);
  assert.equal(blockedCreate.body.code, 'MODULE_FORBIDDEN');
  const blockedList = await readView(`/api/views?site_id=${site.id}&module=deviations`);
  assert.equal(blockedList.status, 403);
  assert.equal(blockedList.body.code, 'MODULE_FORBIDDEN');
  // tasks is granted by the minimal preset.
  const allowedCreate = await createView({ site_id: site.id, module: 'tasks', name: 'Tasks view', payload });
  assert.equal(allowedCreate.status, 201);
  const tasksListed = await readView(`/api/views?site_id=${site.id}&module=tasks`);
  assert.equal(tasksListed.status, 200);
  assert.deepEqual(tasksListed.body.map(view => view.name), ['Tasks view']);
  // A site the member does not belong to is not found.
  const foreign = await readView(`/api/views?site_id=${otherSite.id}&module=tasks`);
  assert.equal(foreign.status, 404);
  assert.equal(foreign.body.code, 'VIEW_NOT_FOUND');
});

const enableAssistant = async (db, site, user) => {
  const gate = governanceFor({ privacyConfig: governancePrivacyConfig() });
  await updateSiteAssistant(db, site.id, { enabled: true, ...authorizationAck(gate) }, user, gate);
  return gate;
};

const assistantToolResult = async (db, { siteId, user, gate, family }) => {
  let calls = 0;
  let toolContent;
  await chat(db, { siteId, user, messages: [{ role: 'user', content: 'Synthetic count' }] }, {
    apiKey: 'synthetic-key', governance: gate,
    fetchImpl: async (_url, options) => {
      if (calls++ === 0) {
        return Response.json({ choices: [{ message: { tool_calls: [{ id: 'synthetic-call',
          function: { name: 'count_records', arguments: JSON.stringify({ family }) } }] } }] });
      }
      const tool = JSON.parse(options.body).messages.find(message => message.role === 'tool');
      toolContent = tool.content;
      return Response.json({ choices: [{ message: { content: 'done' } }] });
    },
  });
  return JSON.parse(toolContent);
};

test('assistant does not return modules the member has denied', async t => {
  const context = await baselineContext(t);
  const site = await baselineSite(context, 'minimal');
  await baselineData(context, site);
  // The minimal preset grants tasks but not deviations.
  const gate = await enableAssistant(context.db, site, context.auth.users.owner);
  const tasksTool = await assistantToolResult(context.db, {
    siteId: site.id, user: context.auth.users.editor, gate, family: 'tasks',
  });
  assert.equal(typeof tasksTool.total, 'number');
  assert.equal(tasksTool.error, undefined);
  const deviationsTool = await assistantToolResult(context.db, {
    siteId: site.id, user: context.auth.users.editor, gate, family: 'deviations',
  });
  assert.equal(deviationsTool.error, 'MODULE_FORBIDDEN');
  assert.equal(deviationsTool.total, undefined);
});

test('the session module map and the navigation follow the preset', async t => {
  const context = await baselineContext(t);
  const site = await baselineSite(context, 'minimal');
  await baselineData(context, site);
  const modules = {};
  for (const module of MODULES) {
    modules[module] = await moduleAllowed(context.db, site.id, context.auth.users.editor, module);
  }
  const hubs = navHubs(modules);
  assert.deepEqual(hubs.map(hub => [hub.id, hub.items]), [
    // S4-I1: exceptions is visible under minimal (quality off); the API stays
    // 200 and the server omits the quality rule sections per member.
    ['regia', ['today', 'exceptions', 'overview', 'lookahead']],
    ['execution', ['tasks', 'diary']],
    ['assurance', ['handover', 'areas']],
    ['logistics', ['places', 'assets']],
    // S4-I2: documents is Core consultation and visible under minimal too.
    ['governance', ['documents', 'client_messages']],
  ]);
});
