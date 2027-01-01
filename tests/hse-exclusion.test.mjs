import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createSite } from '../server/repository.mjs';
import { createServer } from '../server/http.mjs';
import { hashPassword } from '../server/auth.mjs';
import { MODULES, excludedModules, moduleAllowed, ownModuleAccess } from '../server/module-access.mjs';
import { FAMILIES } from '../server/assistant.mjs';
import { RULE_DEFS } from '../server/exceptions.mjs';
import { navHubs, hubForView } from '../app/domain.mjs';
import { messages } from '../app/i18n.mjs';
import { authFixture, requestListener } from './helpers/auth.mjs';
import { openTestDb, isPg } from './helpers/db.mjs';

// S5: the hse capability is excluded from the initial scope (G1). This suite
// pins the shipped exclusion: no preset, per-member grant, owner or demo role
// can activate it, every endpoint of the area answers 403 MODULE_FORBIDDEN,
// the transversal surfaces hide it, and the interface offers no navigation
// entry and an explicit notice on a deep link. The domain logic itself stays
// in the codebase and is covered (with the exclusion lifted) by the hse suites;
// certifications keep their non-medical scope unchanged (H3-6d).

test('HSE capability exclusion (S5)', async t => {
  const { db, close } = await openTestDb();
  t.after(close);
  const { users, cookies } = await authFixture(db);
  const api = requestListener(createServer(db));
  const error = (response, status, code) => {
    assert.equal(response.status, status);
    assert.equal(response.body.code, code);
  };

  // Existing sites keep the pre-preset standard default (migration 113), the
  // preset that used to grant hse to every non-strict module.
  const site = await createSite(db, { code: randomUUID(), name: 'Synthetic exclusion site' },
    { modulePreset: 'standard' });
  for (const role of ['owner', 'editor', 'verifier', 'viewer']) {
    await db.run('INSERT INTO site_members (site_id, user_id, role) VALUES (?, ?, ?)', site.id, users[role].id, role);
  }

  await t.test('the module set still lists hse so the interface can show the inert key', () => {
    assert.ok(MODULES.includes('hse'));
    assert.deepEqual([...excludedModules], ['hse']);
  });

  await t.test('no preset, grant or role grants hse; existing rows stay inert', async () => {
    // An explicit legacy grant row would have activated hse before S5; the
    // exclusion keeps it inert and the row untouched.
    await db.run(`INSERT INTO member_module_access (id, site_id, user_id, module, allowed, created_at, updated_at)
      VALUES (?, ?, ?, 'hse', ${isPg ? 'TRUE' : '1'}, ?, ?)`,
    randomUUID(), site.id, users.editor.id, new Date().toISOString(), new Date().toISOString());
    for (const role of ['owner', 'editor', 'verifier', 'viewer']) {
      assert.equal(await moduleAllowed(db, site.id, users[role], 'hse'), false, role);
      // Owner and demo bypass module checks for every other module; the
      // exclusion precedes that bypass.
      assert.equal(await moduleAllowed(db, site.id, users[role], 'tasks'), true, `tasks ${role}`);
    }
    for (const preset of ['minimal', 'standard', 'full']) {
      await db.run('UPDATE sites SET module_preset = ? WHERE id = ?', preset, site.id);
      assert.equal(await moduleAllowed(db, site.id, users.editor, 'hse'), false, `preset ${preset}`);
      assert.equal(await moduleAllowed(db, site.id, users.owner, 'hse'), false, `preset ${preset} owner`);
    }
    await db.run("UPDATE sites SET module_preset = 'standard' WHERE id = ?", site.id);
    // The demo role cannot activate it either: the bypass covers every other
    // module, never an excluded one.
    const demoSite = await createSite(db, { code: randomUUID(), name: 'Synthetic exclusion demo site' },
      { modulePreset: 'standard' });
    await db.run('UPDATE sites SET demo_sandbox = ? WHERE id = ?', isPg ? true : 1, demoSite.id);
    const demoId = randomUUID();
    await db.run(`INSERT INTO users (id, email, name, password_hash, password_algo, demo_sandbox, created_at)
      VALUES (?, ?, ?, ?, 'scrypt', ${isPg ? 'TRUE' : '1'}, ?)`,
    demoId, 'demo-member@example.invalid', 'Example demo member',
    await hashPassword('Synthetic-test-password!'), new Date().toISOString());
    await db.run('INSERT INTO site_members (site_id, user_id, role) VALUES (?, ?, ?)', demoSite.id, demoId, 'demo_user');
    const demoUser = { id: demoId };
    assert.equal(await moduleAllowed(db, demoSite.id, demoUser, 'hse'), false, 'demo');
    assert.equal(await moduleAllowed(db, demoSite.id, demoUser, 'tasks'), true, 'demo tasks');
    // The stored legacy row survives every denial untouched.
    assert.equal(await db.get('SELECT allowed FROM member_module_access WHERE site_id = ? AND module = ?', site.id, 'hse').then(row => Boolean(row.allowed)), true);
  });

  await t.test('a retained owner denial does not hide a module the server bypasses', async () => {
    const now = new Date().toISOString();
    await db.run(`INSERT INTO member_module_access (id, site_id, user_id, module, allowed, created_at, updated_at)
      VALUES (?, ?, ?, 'logistics', ${isPg ? 'FALSE' : '0'}, ?, ?)`,
    randomUUID(), site.id, users.owner.id, now, now);
    // The owner bypasses module checks on the server; the stored denial stays
    // in the session map but must not hide the module in the shell either.
    assert.equal(await moduleAllowed(db, site.id, users.owner, 'logistics'), true);
    const own = await ownModuleAccess(db, users.owner);
    assert.equal(own[site.id].logistics, false);
    await db.run('DELETE FROM member_module_access WHERE site_id = ? AND user_id = ? AND module = ?',
      site.id, users.owner.id, 'logistics');
  });

  await t.test('the owner matrix and the session map always read hse as inert false', async () => {
    const matrix = await api(`/api/member-access?site_id=${site.id}`, { cookie: cookies.owner });
    assert.equal(matrix.status, 200);
    for (const member of matrix.body.members) assert.equal(member.modules.hse, false);
    const own = await ownModuleAccess(db, users.owner);
    assert.equal(own[site.id].hse, false);
    assert.equal(own[site.id].tasks, true);
    const session = await api('/api/auth/me', { cookie: cookies.owner });
    assert.equal(session.status, 200);
    assert.equal(session.body.modules[site.id].hse, false);
  });

  await t.test('the owner cannot write a member_module_access row for hse', async () => {
    for (const allowed of [true, false]) {
      const response = await api('/api/member-access', { method: 'PUT', cookie: cookies.owner,
        body: { site_id: site.id, member_id: users.editor.id, module: 'hse', allowed } });
      error(response, 400, 'ACCESS_INVALID');
    }
    // The legacy row is still the only one for hse on this site.
    assert.equal((await db.all('SELECT * FROM member_module_access WHERE site_id = ? AND module = ?', site.id, 'hse')).length, 1);
  });

  await t.test('every HSE endpoint answers 403 to every role, MODULE_FORBIDDEN past the role gate', async () => {
    const reads = [
      `/api/hse-events?site_id=${site.id}`,
      `/api/hse-events?site_id=${site.id}&summary=1`,
      `/api/hse/inspections?siteId=${site.id}`,
      `/api/hse/findings?siteId=${site.id}`,
      `/api/hse/assets?siteId=${site.id}`,
      `/api/hse/inspection-templates?siteId=${site.id}`,
      `/api/hse/inspection-template-registry?siteId=${site.id}`,
    ];
    // The hse role gate runs before the module gate, so a viewer keeps its
    // documented HSE_FORBIDDEN; owner, editor and verifier reach the exclusion.
    for (const role of ['owner', 'editor', 'verifier']) {
      for (const path of reads) error(await api(path, { cookie: cookies[role] }), 403, 'MODULE_FORBIDDEN');
    }
    for (const path of reads) {
      const response = await api(path, { cookie: cookies.viewer });
      assert.equal(response.status, 403);
      assert.ok(['HSE_FORBIDDEN', 'FORBIDDEN'].includes(response.body.code), response.body.code);
    }
    // Writes on an existing row: the exclusion denies them without leaking the
    // record, for every role including the owner.
    const eventId = randomUUID();
    await db.run(`INSERT INTO hse_events (id, site_id, type, severity, occurred_on, created_at, updated_at)
      VALUES (?, ?, 'near_miss', 'low', '2026-11-10', ?, ?)`,
    eventId, site.id, new Date().toISOString(), new Date().toISOString());
    const writes = [
      ['POST', '/api/hse-events', { siteId: site.id, type: 'near_miss', severity: 'low', occurredOn: '2026-11-10' }],
      ['PATCH', `/api/hse-events/${eventId}`, { severity: 'high' }],
      ['DELETE', `/api/hse-events/${eventId}`, undefined],
      ['POST', '/api/hse/inspections', { siteId: site.id, assetId: randomUUID(), performedOn: '2026-11-10',
        performedBy: 'Example inspector', mode: 'internal', outcome: 'pass', items: [] }],
      ['POST', '/api/hse/findings', { siteId: site.id, inspectionId: randomUUID(), itemCode: 'any',
        kind: 'observation', description: 'Synthetic finding', severity: 'low' }],
      ['POST', '/api/hse/assets', { siteId: site.id, templateCode: 'it_lifting', name: 'Synthetic subject' }],
    ];
    for (const role of ['owner', 'editor']) {
      for (const [method, path, body] of writes) {
        error(await api(path, { method, body, cookie: cookies[role] }), 403, 'MODULE_FORBIDDEN');
      }
    }
    for (const [method, path, body] of writes) {
      const response = await api(path, { method, body, cookie: cookies.viewer });
      assert.equal(response.status, 403);
      assert.ok(['HSE_FORBIDDEN', 'FORBIDDEN'].includes(response.body.code), response.body.code);
    }
    // The row is untouched: the denial happens before any write.
    assert.equal(await db.get('SELECT severity FROM hse_events WHERE id = ?', eventId).then(row => row.severity), 'low');
  });

  await t.test('the transversal surfaces stay coherent: audit, exceptions, attachments, reconciliation', async () => {
    // Audit entity types tied to the inspection flow require the module: the
    // owner receives the same module refusal. The hse_event type has the older
    // documented precedent of a filtered list instead.
    error(await api(`/api/audit-events?site_id=${site.id}&entity_type=inspection_finding`, { cookie: cookies.owner }), 403, 'MODULE_FORBIDDEN');
    await db.run(`INSERT INTO audit_events (id, site_id, entity_type, entity_id, action, actor, at, changes)
      VALUES (?, ?, 'hse_event', ?, 'create', ?, ?, '{}')`,
    randomUUID(), site.id, randomUUID(), users.owner.id, new Date().toISOString());
    // The audit trail is preserved, not deleted: hse_event entries stay listed
    // in the audit log (D4 minimisation is a separate, non-blocking work item),
    // while the inspection-flow entity types keep their module gate.
    const audit = await api(`/api/audit-events?site_id=${site.id}`, { cookie: cookies.owner });
    assert.equal(audit.status, 200);
    assert.equal(audit.body.some(row => row.entity_type === 'hse_event'), true);
    // The exceptions aggregate hides the hse rule for everyone.
    const exceptions = await api(`/api/exceptions?site_id=${site.id}&rule=hse_certification_expired`, { cookie: cookies.owner });
    assert.equal(exceptions.status, 200);
    assert.equal(exceptions.body.rules.length, 0);
    assert.equal(exceptions.body.summary.evaluatedRules, 0);
    // Attachment routes treat hse entities like any other denied module.
    // Attachment routes treat hse entities like any other denied module; the
    // entity must exist, otherwise the documented 404 precedence applies.
    const hseEntityId = randomUUID();
    await db.run(`INSERT INTO hse_events (id, site_id, type, severity, occurred_on, created_at, updated_at)
      VALUES (?, ?, 'near_miss', 'low', '2026-11-10', ?, ?)`,
    hseEntityId, site.id, new Date().toISOString(), new Date().toISOString());
    const attachmentId = randomUUID();
    await db.run(`INSERT INTO attachments (id, site_id, entity_type, entity_id, filename, mime, size, content_sha256,
      storage_locator, manifest_version, uploaded_by, created_at) VALUES (?, ?, 'hse_event', ?, 'synthetic.pdf',
      'application/pdf', 1, ?, 'synthetic-key', 'v1', ?, ?)`,
    attachmentId, site.id, hseEntityId, '0'.repeat(64), users.owner.id, '2026-11-10T00:00:00.000Z');
    const unfiltered = await api(`/api/attachments?site_id=${site.id}`, { cookie: cookies.owner });
    assert.equal(unfiltered.status, 200);
    assert.equal(JSON.stringify(unfiltered.body).includes(attachmentId), false);
    error(await api(`/api/attachments?site_id=${site.id}&entity_type=hse_event`, { cookie: cookies.owner }), 403, 'MODULE_FORBIDDEN');
    error(await api(`/api/attachments/${attachmentId}`, { cookie: cookies.owner }), 403, 'MODULE_FORBIDDEN');
    error(await api('/api/attachments', { method: 'POST', cookie: cookies.owner,
      body: { entity_type: 'hse_event', entity_id: hseEntityId } }), 403, 'MODULE_FORBIDDEN');
    // The HSE inspection reconciliation answers its documented refusal for the
    // excluded module (the attribution role gate runs first); a GET on the
    // collection keeps the opaque route-not-found answer it has always given.
    const reconciliation = await api(`/api/sites/${site.id}/people-reconciliation/hse_inspections/previews`,
      { method: 'POST', body: {}, cookie: cookies.owner });
    assert.equal(reconciliation.status, 403);
    assert.equal(reconciliation.body.code, 'HSE_INSPECTION_FORBIDDEN');
  });

  await t.test('the assistant never exposes the excluded capability', async () => {
    const families = Object.values(FAMILIES).map(family => family.table);
    for (const table of families) assert.match(table, /^(?!hse_)/, table);
    // The module resolution falls back to the family name itself, so a
    // smuggled hse family resolves to the excluded module and is refused.
    assert.equal(FAMILIES.hse_events, undefined);
    assert.equal(RULE_DEFS.some(rule => rule.module === 'hse'), true); // declared, but never evaluated: pinned above
    // G1 keeps the certifications module: qualifications and training only,
    // the structured medical category stays excluded (H3-6d).
    const { CERT_CATEGORIES } = await import('../app/domain.mjs');
    assert.deepEqual([...CERT_CATEGORIES], ['qualification', 'training', 'other']);
  });

  await t.test('the interface offers no navigation entry and the deep link shows the explicit notice', () => {
    assert.ok(!navHubs({}).flatMap(hub => hub.items).includes('hse'), 'no hub entry without grants');
    assert.ok(!navHubs(Object.fromEntries(MODULES.map(module => [module, true]))).flatMap(hub => hub.items).includes('hse'),
      'no hub entry even with every module granted');
    assert.equal(hubForView('hse'), null);
    for (const language of ['it', 'en']) {
      assert.equal(typeof messages[language].hseOutOfScope, 'string');
      assert.equal(typeof messages[language].hseOutOfScopeHint, 'string');
    }
    assert.equal(messages.it.hseOutOfScope.includes('perimetro'), true);
    assert.equal(messages.en.hseOutOfScope.includes('scope'), true);
  });

  await t.test('the shell denies the excluded view to owner and demo even without session grants', async () => {
    // The owner and demo module fallback in app.mjs carries hse:false, so the
    // exclusion notice renders before any session module map could say
    // otherwise; the loader is never invoked.
    const { readFile } = await import('node:fs/promises');
    const { createContext, runInContext } = await import('node:vm');
    const source = await readFile(new URL('../app/app.mjs', import.meta.url), 'utf8');
    const modulesFragment = source.slice(source.indexOf('const role = () =>'), source.indexOf('const moduleResources = {'));
    const renderer = source.slice(source.indexOf('function renderCore()'), source.indexOf('// Sorting and per-column'));
    assert.ok(modulesFragment.includes('ownerModules') && modulesFragment.includes('const permissions'), 'fragment covers the module resolution');
    const { corePermissions, visibleModules } = await import('../app/domain.mjs');
    const run = (siteRole, modules) => {
      const calls = [], main = { html: '', insertAdjacentHTML(position, html) { this.html += html; }, setAttribute() {} };
      const context = createContext({
        messages, language: 'it', view: 'hse', siteId: 'site-1',
        session: { user: { id: 'user-1' }, roles: [{ site_id: 'site-1', role: siteRole }],
          ...(modules ? { modules: { 'site-1': modules } } : {}) },
        state: {}, offline: false, navigator: { onLine: true }, columnFiltersOn: false, coreFilters: {},
        hseView: 'register', hseAssetDetail: { id: '', expanded: new Set() },
        visibleModules, corePermissions,
        $: selector => selector === '#main' ? main : null,
        heading: () => '<h1>View</h1>', button: () => '',
        empty: (title, subtitle) => `<p class="empty">${messages.it[title]}${messages.it[subtitle]}</p>`,
        t: key => messages.it[key], esc: value => String(value ?? ''),
        renderHseViewToggle: () => '<div class="view-toggle"></div>',
        moduleResources: { hse: ['hse', 'hseAssets'] },
        coreResource: name => { calls.push(name); return { pending: true, name }; },
        renderDeviations() {}, renderProgress() {}, renderBookings() {}, renderImpacts() {},
        renderTools() {}, renderCertifications() {},
        renderAuditPanel: () => '<aside></aside>', bindAuditPanel() {}, enhanceCoreTables: () => {},
        errorMessage: () => 'Synthetic error',
      });
      runInContext(modulesFragment, context);
      runInContext(renderer, context);
      runInContext('renderCore()', context);
      return { calls, html: main.html, visible: runInContext('moduleVisible("hse")', context), context };
    };
    for (const siteRole of ['owner', 'demo_user']) {
      const denied = run(siteRole);
      assert.equal(denied.visible, false, `${siteRole}: moduleVisible('hse')`);
      assert.deepEqual(denied.calls, [], `${siteRole} requests no data`);
      assert.ok(denied.html.includes(messages.it.hseOutOfScope), `${siteRole} shows the exclusion notice`);
      assert.ok(denied.html.includes(messages.it.hseOutOfScopeHint), `${siteRole} shows the exclusion hint`);
      assert.doesNotMatch(denied.html, /view-toggle/);
      // A session map that carries the shipped hse:false denies the view the
      // same way, for owner and demo alike.
      const sessionDenied = run(siteRole, Object.fromEntries(MODULES.map(module => [module, module !== 'hse'])));
      assert.equal(sessionDenied.visible, false, `${siteRole} with session map`);
      assert.deepEqual(sessionDenied.calls, [], `${siteRole} with session map requests no data`);
      assert.ok(sessionDenied.html.includes(messages.it.hseOutOfScope), `${siteRole} with session map shows the notice`);
    }
    // A future re-activation (the lift the browser regressions perform) grants
    // hse in the session again: the shell follows the session map, the view
    // loads its resources and no exclusion notice replaces the data. This is
    // the C03 regression path.
    for (const siteRole of ['owner', 'demo_user']) {
      const lifted = run(siteRole, Object.fromEntries(MODULES.map(module => [module, true])));
      assert.equal(lifted.visible, true, `${siteRole} lifted: moduleVisible('hse')`);
      assert.deepEqual(lifted.calls, ['hse'], `${siteRole} lifted requests the register`);
      assert.ok(!lifted.html.includes(messages.it.hseOutOfScope), `${siteRole} lifted shows no exclusion notice`);
      // The overlay respects the per-role base: the owner keeps registry, the
      // demo suppression survives the session map.
      assert.equal(runInContext('siteModules("site-1").registry', lifted.context),
        siteRole === 'demo_user' ? false : true, `${siteRole} registry`);
    }
    // A retained per-member denial on a module the owner bypasses on the
    // server is ignored by the overlay: only the excluded capability follows
    // the session map.
    const retained = run('owner', { ...Object.fromEntries(MODULES.map(module => [module, true])), logistics: false });
    assert.equal(runInContext('moduleVisible("logistics")', retained.context), true, 'owner retained denial keeps the bypass');
    assert.equal(runInContext('moduleVisible("hse")', retained.context), true, 'owner lifted hse');
  });
});
