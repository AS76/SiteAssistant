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
import { saveModuleAccess, MODULES, moduleAllowed } from '../server/module-access.mjs';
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
];

// The modules each probe requires. A probe answers 200 only when every gate
// module is granted; otherwise the route answers 403 MODULE_FORBIDDEN.
const GATES = {
  dashboard: ['overview', 'deviations', 'progress', 'bookings', 'wbs', 'impacts'],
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
  documents: ['documents'],
  'attachments (site)': [],
  'attachments (task)': ['tasks'],
};

// The expected status maps are the baseline: they will be updated in the
// S2–S5 slices.
const PRESET_EXPECTED = {
  minimal: {
    dashboard: 403, report: 403, 'reporting/overview': 403, 'exceptions (site)': 200,
    tasks: 200, diary: 200, deviations: 403, progress: 403, bookings: 403, wbs: 403,
    impacts: 403, tools: 403, documents: 403, 'attachments (site)': 200, 'attachments (task)': 200,
  },
  standard: {
    dashboard: 200, report: 200, 'reporting/overview': 200, 'exceptions (site)': 200,
    tasks: 200, diary: 200, deviations: 200, progress: 200, bookings: 403, wbs: 200,
    impacts: 200, tools: 200, documents: 403, 'attachments (site)': 200, 'attachments (task)': 200,
  },
  full: Object.fromEntries(PROBES.map(([name]) => [name, 200])),
};

// The modules a single-module denial can target: overview and sites are
// always allowed and cannot be denied.
const DENIABLE_MODULES = MODULES.filter(module => module !== 'overview' && module !== 'sites');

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
  // preset does not grant (deviations, progress, bookings, wbs, impacts and the
  // reporting scope), so they answer 403 MODULE_FORBIDDEN.
  for (const path of [`/api/dashboard?site_id=${site.id}`, `/api/report?site_id=${site.id}`, '/api/reporting/overview']) {
    const response = await read(path);
    assert.equal(response.status, 403);
    assert.equal(response.body.code, 'MODULE_FORBIDDEN');
  }
  // The exceptions area has no module gate: it stays reachable.
  const exceptions = await read(`/api/exceptions?site_id=${site.id}`);
  assert.equal(exceptions.status, 200);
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
    ['regia', ['today', 'overview', 'lookahead']],
    ['execution', ['tasks', 'diary']],
    ['assurance', ['handover', 'areas']],
    ['logistics', ['places', 'assets']],
    ['governance', ['client_messages']],
  ]);
});
