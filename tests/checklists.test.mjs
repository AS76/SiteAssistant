import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { TEMPLATES, templatesForJurisdiction, findTemplate } from '../server/checklists.mjs';
import { approveTemplate, createTemplate } from '../server/hse-templates.mjs';
import { createServer } from '../server/http.mjs';
import { createSite } from '../server/repository.mjs';
import { saveModuleAccess } from '../server/module-access.mjs';
import { authFixture } from './helpers/auth.mjs';
import { openTestDb } from './helpers/db.mjs';
// S5 keeps the hse domain logic in the codebase while denying it at the grant
// level; this suite lifts the exclusion for the process to keep covering that
// logic (see tests/helpers/exclusion.mjs).
import { liftExcludedCapabilities } from "./helpers/exclusion.mjs";
liftExcludedCapabilities();

const expected = [
  ['it_lifting', 'IT', 'tool', 24, 'D.Lgs. 81/2008, Allegato VII'],
  ['it_ppe', 'IT', 'ppe', 12, 'D.Lgs. 81/2008, Titolo III, Capo II'],
  ['it_scaffolding', 'IT', 'site_work', 3, 'D.Lgs. 81/2008, Titolo IV'],
  ['uk_lifting', 'UK', 'tool', 12, 'LOLER 1998'],
  ['uk_lifting_accessories', 'UK', 'tool', 6, 'LOLER 1998'],
  ['uk_ppe', 'UK', 'ppe', 12, 'PPE at Work Regulations 1992'],
  ['uk_scaffolding', 'UK', 'site_work', 3, 'Work at Height Regulations 2005'],
];

test('checklist families are filtered by jurisdiction', () => {
  for (const jurisdiction of ['IT', 'UK']) {
    const families = templatesForJurisdiction(jurisdiction);
    assert.deepEqual(families.map(template => template.code),
      expected.filter(row => row[1] === jurisdiction).map(row => row[0]));
    for (const template of families) {
      assert.equal(template.jurisdiction, jurisdiction);
      assert.ok(template.code.startsWith(`${jurisdiction.toLowerCase()}_`));
    }
  }
  assert.deepEqual(templatesForJurisdiction('unknown'), []);
});

test('all seven draft templates have valid metadata and unique visual checks', () => {
  assert.equal(TEMPLATES.length, 7);
  assert.equal(new Set(TEMPLATES.map(template => template.code)).size, TEMPLATES.length);
  assert.deepEqual(TEMPLATES.map(({ code, jurisdiction, kind, intervalMonths, reference }) =>
    [code, jurisdiction, kind, intervalMonths, reference]), expected);
  for (const template of TEMPLATES) {
    assert.equal(template.draft, true);
    assert.equal(template.status, 'draft');
    assert.equal(template.frequency_verified, false);
    assert.ok(Number.isInteger(template.intervalMonths) && template.intervalMonths > 0);
    assert.match(template.code, /^[a-z]+(?:_[a-z]+)*$/);
    assert.match(template.category, /^[a-z]+(?:_[a-z]+)*$/);
    for (const field of ['title', 'reference', 'source']) {
      assert.equal(typeof template[field], 'string');
      assert.ok(template[field].trim().length > 0);
    }
    assert.ok(template.items.length >= 8 && template.items.length <= 14);
    assert.equal(new Set(template.items.map(item => item.code)).size, template.items.length);
    assert.ok(template.items.some(item => item.critical));
    for (const item of template.items) {
      assert.match(item.code, /^[a-z]+(?:_[a-z]+)*$/);
      assert.equal(typeof item.critical, 'boolean');
      assert.equal(typeof item.label, 'string');
      assert.ok(item.label.trim().length > 0);
    }
  }
  for (const [family, code, expected] of [
    ['it_lifting', 'structure', true], ['it_lifting', 'identification', false],
    ['uk_lifting_accessories', 'hooks', true], ['uk_lifting_accessories', 'rated_load', false],
    ['uk_ppe', 'harness_webbing', true], ['uk_ppe', 'gloves', false],
    ['it_scaffolding', 'guardrails', true], ['uk_scaffolding', 'load_signs', false],
  ]) assert.equal(findTemplate(family).items.find(item => item.code === code).critical, expected);
});

test('findTemplate returns the catalogue entry or undefined', () => {
  for (const template of TEMPLATES) assert.equal(findTemplate(template.code), template);
  assert.equal(findTemplate('unknown_template'), undefined);
});

test('inspection template HTTP catalogue', async t => {
  const database = await openTestDb();
  const { db } = database;
  const server = createServer(db);
  t.after(async () => {
    try {
      if (server.listening) await new Promise((resolve, reject) => {
        server.close(error => error ? reject(error) : resolve());
        server.closeAllConnections();
      });
    } finally {
      await database.close();
    }
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const { users, cookies } = await authFixture(db);
  const sites = {};
  for (const jurisdiction of ['IT', 'UK']) {
    const site = await createSite(db, { code: randomUUID(), name: 'Synthetic checklist site', jurisdiction });
    for (const role of ['owner', 'editor', 'verifier', 'viewer']) {
      await db.run('INSERT INTO site_members (site_id, user_id, role) VALUES (?, ?, ?)', site.id, users[role].id, role);
    }
    sites[jurisdiction] = site;
  }
  const path = '/api/hse/inspection-templates';
  const get = async (url, role = 'editor') => {
    const response = await fetch(`${base}${url}`, { headers: role ? { cookie: cookies[role] } : {} });
    return { status: response.status, body: await response.json() };
  };
  const error = (response, status, code) => {
    assert.equal(response.status, status);
    assert.equal(response.body.code, code);
  };

  await t.test('Italian and British sites receive only their own families', async () => {
    for (const jurisdiction of ['IT', 'UK']) {
      const query = `?siteId=${sites[jurisdiction].id}`;
      const response = await get(`${path}${query}`);
      assert.equal(response.status, 200);
      assert.deepEqual(response, await get(`/api/hse/inspection-template-registry${query}`));
      assert.equal(response.body.jurisdiction, jurisdiction);
      assert.deepEqual(response.body.templates.map(template => template.code),
        templatesForJurisdiction(jurisdiction).map(template => template.code).sort());
    }
  });

  await t.test('the HTTP catalogue exposes the seed versions as frequency-unverified drafts', async () => {
    const templateFields = ['category', 'code', 'draft', 'frequency_verified', 'id', 'intervalMonths',
      'items', 'jurisdiction', 'kind', 'language', 'reference', 'references', 'scope_kind', 'source', 'status', 'title', 'version'];
    for (const jurisdiction of ['IT', 'UK']) {
      const { status, body } = await get(`${path}?siteId=${sites[jurisdiction].id}`);
      assert.equal(status, 200);
      assert.ok(body.templates.length > 0);
      for (const template of body.templates) {
        assert.deepEqual(Object.keys(template).sort(), templateFields);
        assert.equal(template.status, 'draft');
        assert.equal(template.draft, true);
        assert.equal(template.frequency_verified, false);
        assert.equal(template.id, `tpl_${template.code}_v1`);
        assert.equal(template.version, 1);
        assert.deepEqual(template.items, findTemplate(template.code).items.map((item, position) => ({
          ...item, position, item_type: 'conformity', na_allowed: true, na_requires_reason: true,
          evidence_required_on: null, guidance: null,
        })));
      }
    }
  });

  await t.test('the live catalogue shows the version that can be used to record an inspection', async () => {
    const siteId = sites.IT.id, code = 'synthetic_live_catalogue';
    const fields = { siteId, code, kind: 'tool', category: 'lifting', title: 'Approved checklist',
      intervalMonths: 12, frequencyVerified: true, referenceStatus: 'VERIFICATO',
      reference: 'Synthetic reference', source: 'Synthetic source',
      items: [{ code: 'first', label: 'Approved check', critical: true }] };
    const first = await createTemplate(db, fields, users.owner);
    await approveTemplate(db, first.id, siteId, users.owner);
    const draft = await createTemplate(db, { ...fields, title: 'Later draft', items: [
      { code: 'second', label: 'Draft check', critical: true },
    ] }, users.owner);
    const live = await get(`${path}?siteId=${siteId}`);
    const manage = await get(`/api/hse/inspection-template-registry?siteId=${siteId}`);
    assert.equal(live.status, 200);
    assert.equal(manage.status, 200);
    const selected = live.body.templates.find(template => template.code === code);
    assert.deepEqual([selected.id, selected.status, selected.items[0].code], [first.id, 'approved', 'first']);
    assert.equal(manage.body.templates.find(template => template.code === code).id, draft.id);
  });

  await t.test('the catalogue follows the HSE read roles', async () => {
    for (const role of ['owner', 'editor', 'verifier']) {
      assert.equal((await get(`${path}?siteId=${sites.IT.id}`, role)).status, 200);
    }
    error(await get(`${path}?siteId=${sites.IT.id}`, 'viewer'), 403, 'FORBIDDEN');
  });

  await t.test('missing, empty and malformed site ids give validation errors', async () => {
    for (const query of ['', '?siteId=', '?siteId=not-a-uuid']) {
      error(await get(`${path}${query}`), 400, 'VALIDATION_ERROR');
    }
  });

  await t.test('UUIDs are case insensitive', async () => {
    const response = await get(`${path}?siteId=${sites.UK.id.toUpperCase()}`);
    assert.equal(response.status, 200);
    assert.equal(response.body.jurisdiction, 'UK');
  });

  await t.test('an existing site without membership gives 404', async () => {
    const other = await createSite(db, { code: randomUUID(), name: 'Synthetic unrelated site' });
    error(await get(`${path}?siteId=${other.id}`), 404, 'SITE_NOT_FOUND');
  });

  await t.test('an unknown site gives 404', async () => {
    error(await get(`${path}?siteId=${randomUUID()}`), 404, 'SITE_NOT_FOUND');
  });

  await t.test('catalogue reads leave audit history unchanged', async () => {
    const before = await db.all('SELECT * FROM audit_events ORDER BY id');
    assert.equal((await get(`${path}?siteId=${sites.IT.id}`)).status, 200);
    assert.deepEqual(await db.all('SELECT * FROM audit_events ORDER BY id'), before);
  });

  await t.test('the HSE module denial matches the events route', async () => {
    await saveModuleAccess(db, { siteId: sites.IT.id, memberId: users.editor.id,
      module: 'hse', allowed: false }, users.owner);
    for (const route of [path, '/api/hse-events']) {
      error(await get(`${route}?siteId=${sites.IT.id}`), 403, 'MODULE_FORBIDDEN');
      assert.equal((await get(`${route}?siteId=${sites.UK.id}`)).status, 200);
      assert.equal((await get(`${route}?siteId=${sites.IT.id}`, 'owner')).status, 200);
    }
  });

  await t.test('the catalogue requires authentication', async () => {
    error(await get(`${path}?siteId=${sites.IT.id}`, null), 401, 'AUTH_REQUIRED');
  });

  await t.test('demo catalogue reads require an accessible sandbox membership', async () => {
    const sandbox = await createSite(db, { code: randomUUID(), name: 'Synthetic checklist sandbox', jurisdiction: 'IT' },
      { demoSandbox: true });
    const demo = users.viewer;
    await db.run('UPDATE users SET demo_sandbox = TRUE WHERE id = ?', demo.id);
    await db.run("UPDATE site_members SET role = 'demo_user' WHERE site_id = ? AND user_id = ?", sites.IT.id, demo.id);
    const sandboxUrl = `${path}?siteId=${sandbox.id}`;
    // No membership on the sandbox yet (F-22): the answer is the one for a site that does not exist.
    error(await get(sandboxUrl, 'viewer'), 404, 'SITE_NOT_FOUND');
    await db.run("INSERT INTO site_members VALUES (?, ?, 'demo_user')", sandbox.id, demo.id);
    const response = await get(sandboxUrl, 'viewer');
    assert.equal(response.status, 200);
    assert.equal(response.body.jurisdiction, 'IT');
    // The demo membership on the production site is outside the demo scope (F-22):
    // the answer is the one for a site that does not exist.
    error(await get(`${path}?siteId=${sites.IT.id}`, 'viewer'), 404, 'SITE_NOT_FOUND');
  });
});
