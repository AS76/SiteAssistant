const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { once } = require('node:events');
const { createHash } = require('node:crypto');

const ORIGIN = 'https://siteassistant.asassi.cloud';
const API_ORIGIN = 'https://api.siteassistant.asassi.cloud';
const DAY = '2026-12-07T12:00:00.000Z';
const PDF = {
  name: 'synthetic-quality-evidence.pdf',
  mimeType: 'application/pdf',
  buffer: Buffer.from('%PDF-1.7\nSynthetic browser quality evidence\n%%EOF\n'),
};
const PDF_SHA256 = createHash('sha256').update(PDF.buffer).digest('hex');
const appRoot = path.resolve(__dirname, '../app');

// API and page share one pinned instant. Assertions use versions and actors,
// never timestamp ordering: several valid acts deliberately share `at`.
function freezeServerDay() {
  const RealDate = Date;
  globalThis.Date = class extends RealDate {
    constructor(...args) { super(...(args.length ? args : [DAY])); }
    static now() { return RealDate.parse(DAY); }
  };
}

async function setup() {
  const { openDb } = await import('../server/db.mjs');
  const { createServer } = await import('../server/http.mjs');
  const { seed } = await import('../server/seed.mjs');
  const { saveModuleAccess } = await import('../server/module-access.mjs');
  const { MemoryObjectStorage } = await import('./helpers/object-storage.mjs');
  const db = await openDb(':memory:', { driver: 'sqlite' });
  let server, browser;
  try {
    await seed(db, { environment: 'test' });
    const site = await db.get("SELECT * FROM sites WHERE code = 'FITT-01'");
    const other = await db.get("SELECT * FROM sites WHERE code = 'FITT-02'");
    const owner = await db.get('SELECT id FROM users WHERE email = ?', 'owner@example.invalid');
    const editor = await db.get('SELECT id FROM users WHERE email = ?', 'editor@example.invalid');
    for (const module of ['quality', 'documents']) {
      await saveModuleAccess(db, { siteId: site.id, memberId: editor.id, module, allowed: true }, owner);
      await saveModuleAccess(db, { siteId: other.id, memberId: editor.id, module, allowed: true }, owner);
    }
    server = createServer(db, {
      authBypassUser: '', production: false, staticDir: null, publicUrl: ORIGIN,
      mailer: async () => { throw new Error('Unexpected mail in synthetic quality browser test'); },
      storage: new MemoryObjectStorage(),
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    browser = await chromium.launch({
      executablePath: process.env.CHROMIUM_PATH || undefined,
      headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'],
    });
    return {
      db, server, browser, site, other, owner, editor,
      apiUrl: `http://127.0.0.1:${server.address().port}`,
    };
  } catch (error) {
    await browser?.close();
    if (server?.listening) await new Promise(resolve => server.close(resolve));
    await db.close();
    throw error;
  }
}

async function hasText(locator, value) {
  const match = locator.filter({ hasText: value });
  await match.waitFor({ state: 'visible' });
  assert.ok((await match.textContent()).includes(value), `Missing text: ${value}`);
}
async function closeModal(page) {
  if (await page.locator('#modal').isVisible()) {
    await page.locator('#modal .modal-header [data-command=close-modal]').click();
    await page.locator('#modal').waitFor({ state: 'hidden' });
  }
}
async function go(page, view) {
  await closeModal(page);
  if (new URL(page.url()).hash === `#${view}`) return;
  await page.evaluate(next => { location.hash = next; }, view);
  await page.waitForURL(url => url.hash === `#${view}`);
}
async function selectSite(page, site) {
  await page.locator(`#site-select option[value="${site.id}"]`).waitFor({ state: 'attached' });
  await page.selectOption('#site-select', site.id);
  await hasText(page.locator('#topbar-code'), site.code);
  await page.waitForFunction(() => !document.querySelector('#site-select').disabled);
  assert.equal(await page.locator('#site-select').inputValue(), site.id);
}
async function signIn(page, role, site) {
  await page.locator('#login-form [name=email]').fill(`${role}@example.invalid`);
  await page.locator('#login-form [name=password]').fill(`Local-${role}-5b!`);
  await page.locator('#login-form [type=submit]').click();
  await page.locator('#login-form').waitFor({ state: 'detached' });
  await selectSite(page, site);
}

async function withRole(env, role, run) {
  const context = await env.browser.newContext({
    viewport: { width: 1440, height: 900 }, serviceWorkers: 'block', locale: 'it-IT', timezoneId: 'UTC',
  });
  const errors = [], unexpected = [];
  const page = await context.newPage();
  page.setDefaultTimeout(15000);
  page.on('pageerror', error => errors.push(error.message));
  await page.clock.setFixedTime(new Date(DAY));
  await context.route('**/*', async route => {
    const request = route.request(), url = new URL(request.url());
    if (![ORIGIN, API_ORIGIN].includes(url.origin)) {
      unexpected.push(url.origin);
      return route.abort('blockedbyclient');
    }
    if (url.pathname.startsWith('/api/')) {
      const response = await route.fetch({
        url: `${env.apiUrl}${url.pathname}${url.search}`,
        headers: { ...request.headers(), origin: ORIGIN }, maxRedirects: 0,
      });
      assert.ok(response.status() < 300 || response.status() >= 400, 'Unexpected API redirect');
      const body = await response.body();
      return route.fulfill({ status: response.status(), headers: response.headers(), body });
    }
    if (url.origin !== ORIGIN) return route.abort('blockedbyclient');
    const file = url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname.slice(1));
    const shell = ['index.html', 'app.mjs', 'api.mjs', 'webauthn-client.mjs', 'domain.mjs', 'navigation.mjs', 'hse-permissions.mjs',
      'dashboard-layout.mjs', 'certifications-expiring-ui.mjs', 'progress-declarations-ui.mjs', 'documents-ui.mjs', 'correspondence-ui.mjs', 'quality-ui.mjs', 'quality-wir-ui.mjs', 'quality-itp-ui.mjs', 'punch-list-ui.mjs', 'weekly-commitments-ui.mjs', 'exceptions-ui.mjs', 'status-glyphs.mjs', 'offline.mjs', 'storage-manifest.mjs', 'i18n.mjs', 'language.mjs', 'places-ui.mjs', 'place-selector.mjs', 'task-locations-ui.mjs', 'attachment-evidence-ui.mjs',
      'assets-ui.mjs', 'registry-ui.mjs',
      'styles.css', 'fonts.css', 'manifest.webmanifest', 'assets/logo.svg'];
    if (!shell.includes(file) && !/^assets\/fonts\/[a-z0-9-]+\.woff2$/.test(file)) return route.abort('blockedbyclient');
    const contentType = ({ '.html': 'text/html', '.css': 'text/css', '.mjs': 'text/javascript',
      '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' })[path.extname(file)];
    return route.fulfill({ contentType, body: await fs.readFile(path.join(appRoot, file)) });
  });
  try {
    await page.goto(`${ORIGIN}/#today`);
    await signIn(page, role, env.site);
    await run(page);
    assert.deepEqual(errors, [], 'Page errors');
    assert.deepEqual(unexpected, [], 'External requests');
  } finally {
    await context.close();
  }
}

async function writeResponse(page, { path: pathname, method = 'POST', status }, action) {
  const pending = page.waitForResponse(response => {
    const url = new URL(response.url());
    // route.fetch targets loopback and may expose that URL on the response;
    // method + API pathname identify the write as in the existing C03 runner.
    return url.pathname === pathname && response.request().method() === method;
  }, { timeout: 15000 });
  await action();
  const response = await pending;
  assert.equal(response.status(), status, `${method} ${pathname}`);
  return status === 204 ? null : response.json();
}
async function submitForm(page, form, response) {
  await form.waitFor({ state: 'visible' });
  return writeResponse(page, response, () => form.locator('[type=submit]').click());
}

async function createPlace(page, name) {
  await go(page, 'places');
  const create = page.locator('[data-place-action=create]');
  await create.waitFor({ state: 'visible' });
  await page.waitForFunction(() => !document.querySelector('[data-place-action="create"]').disabled);
  await create.click();
  const dialog = page.locator('dialog.places-dialog');
  await dialog.locator('[name=name]').fill(name);
  await dialog.locator('[name=kind]').selectOption('building');
  const saved = await writeResponse(page, { path: '/api/places', status: 201 },
    () => dialog.locator('[type=submit]').click());
  await dialog.waitFor({ state: 'detached' });
  await page.locator(`[data-place-open="${saved.id}"]`).waitFor({ state: 'attached' });
  return saved;
}

async function createIssuedRevision(page, marker) {
  await go(page, 'documents');
  await page.locator('[data-command=document-new]').click();
  const create = page.locator('#document-create-form');
  await create.locator('[name=number]').fill(`${marker}-DOC-001`);
  await create.locator('[name=title]').fill(`Synthetic ${marker} controlled document`);
  await create.locator('[name=category]').selectOption('report');
  await create.locator('[name=issuer]').fill('Synthetic quality issuer');
  const document = await submitForm(page, create, { path: '/api/documents', status: 201 });
  await page.locator('#modal').waitFor({ state: 'hidden' });
  await page.locator(`[data-command=document-open][data-id="${document.id}"]`).click();
  const revisionForm = page.locator('[data-document-form=revision]');
  await revisionForm.locator('[name=label]').fill('A');
  await revisionForm.locator('[name=note]').fill(`Synthetic ${marker} revision for quality inspection`);
  const revision = await submitForm(page, revisionForm,
    { path: `/api/documents/${document.id}/revisions`, status: 201 });
  const upload = page.locator(`[data-document-form=revision-upload][data-revision="${revision.id}"]`);
  await upload.locator('[name=file]').setInputFiles(PDF);
  await submitForm(page, upload, { path: `/api/documents/revisions/${revision.id}/attachment`, status: 201 });
  const issue = page.locator(`[data-document-form=issue][data-revision="${revision.id}"]`);
  await issue.locator('[name=note]').fill(`Synthetic ${marker} issue for construction use`);
  await submitForm(page, issue, { path: `/api/documents/revisions/${revision.id}/issue`, status: 200 });
  await page.locator(`[data-revision-id="${revision.id}"] .document-state-issued`).waitFor({ state: 'visible' });
  return { documentId: document.id, revisionId: revision.id };
}

async function openNcr(page, id) {
  await go(page, 'quality');
  await page.locator(`[data-command=quality-open][data-id="${id}"]`).click();
  const detail = page.locator(`#modal [data-quality-id="${id}"]`);
  await detail.waitFor({ state: 'visible' });
  return detail;
}
async function createNcr(page, refs, marker) {
  await go(page, 'quality');
  await page.locator('[data-command=quality-new]').click();
  const form = page.locator('[data-quality-form=create]');
  await form.locator('[name=title]').fill(`Synthetic ${marker} nonconformance`);
  await form.locator('[name=description]').fill(`Synthetic ${marker} nonconformance description`);
  await form.locator('[name=severity]').selectOption('high');
  await form.locator('[name=source]').selectOption('internal');
  await form.locator('[name=responsibleCompanyName]').fill('Synthetic responsible contractor');
  await form.locator('[name=placeId]').fill(refs.placeId);
  await form.locator('[name=documentRevisionId]').fill(refs.revisionId);
  const ncr = await submitForm(page, form, { path: '/api/quality/ncrs', status: 201 });
  await page.locator('#modal').waitFor({ state: 'hidden' });
  return ncr;
}
async function ncrTransition(page, ncrId, kind, expectedStatus) {
  const form = page.locator(`#modal [data-quality-form="${kind}"][data-ncr="${ncrId}"]`);
  const saved = await submitForm(page, form, { path: `/api/quality/ncrs/${ncrId}/events`, status: 200 });
  if (expectedStatus) await page.locator(`#modal .quality-status-${expectedStatus}`).waitFor({ state: 'visible' });
  return saved;
}

async function openWir(page, id) {
  await go(page, 'wirs');
  await page.locator(`[data-command=wir-open][data-id="${id}"]`).click();
  const detail = page.locator(`#modal [data-wir-id="${id}"]`);
  await detail.waitFor({ state: 'visible' });
  return detail;
}
async function createWir(page, refs, marker) {
  await go(page, 'wirs');
  await page.locator('[data-command=wir-new]').click();
  const form = page.locator('[data-wir-form=create]');
  await form.locator('[name=title]').fill(`Synthetic ${marker} work inspection`);
  await form.locator('[name=description]').fill(`Synthetic ${marker} inspection request description`);
  await form.locator('[name=placeId]').selectOption(refs.placeId);
  await form.locator('[name=documentRevisionId]').fill(refs.revisionId);
  await form.locator('[name=itpPointCode]').fill(`${marker}-ITP-01`);
  const wir = await submitForm(page, form, { path: '/api/quality/wirs', status: 201 });
  await page.locator('#modal').waitFor({ state: 'hidden' });
  return wir;
}
async function inspectWir(page, wir, { outcome, note, ncrId }) {
  const form = page.locator(`#modal [data-wir-form=inspect][data-wir="${wir.id}"]`);
  await form.locator(`[name=outcome][value="${outcome}"]`).check();
  await form.locator('[name=note]').fill(note);
  if (ncrId) {
    const select = form.locator('[name=qualityNcrId]');
    await select.waitFor({ state: 'visible' });
    assert.equal(await select.isEnabled(), true);
    await select.selectOption(ncrId);
  }
  const saved = await submitForm(page, form, { path: `/api/quality/wirs/${wir.id}/events`, status: 200 });
  await page.locator(`#modal .wir-status-${saved.status}`).waitFor({ state: 'visible' });
  return saved;
}

async function referenceRows(env, refs) {
  const place = await env.db.get('SELECT * FROM places WHERE id = ?', refs.placeId);
  const document = await env.db.get('SELECT * FROM documents WHERE id = ?', refs.documentId);
  const revision = await env.db.get('SELECT * FROM document_revisions WHERE id = ?', refs.revisionId);
  assert.ok(place && !place.archived_at && place.site_id === env.site.id);
  assert.equal(document.current_revision_id, revision.id);
  assert.equal(revision.document_id, document.id);
  const issued = await env.db.all("SELECT * FROM document_revision_events WHERE revision_id = ? AND event = 'issued'", revision.id);
  assert.equal(issued.length, 1);
  const file = await env.db.get("SELECT * FROM attachments WHERE entity_type = 'document_revision' AND entity_id = ?", revision.id);
  assert.equal(file.content_sha256, PDF_SHA256);
  assert.equal(Number(file.size), PDF.buffer.length);
}

async function s1(env) {
  const refs = {};
  await withRole(env, 'owner', async page => {
    const place = await createPlace(page, 'Synthetic S1 inspection building');
    Object.assign(refs, { placeId: place.id }, await createIssuedRevision(page, 'S1'));
    refs.wir = await createWir(page, refs, 'S1');
    assert.equal(refs.wir.displayNumber, 'WIR-0001');
    assert.equal(refs.wir.status, 'requested');
  });
  await referenceRows(env, refs);

  await withRole(env, 'editor', async page => {
    await openWir(page, refs.wir.id);
    const inspected = await inspectWir(page, refs.wir, {
      outcome: 'passed', note: 'Synthetic S1 independent passed inspection',
    });
    assert.equal(inspected.version, 2);
    assert.equal(await page.locator('#modal [data-wir-form=attachment]').count(), 0);
    assert.equal(await page.locator('#modal [data-wir-form=inspect]').count(), 0);
  });

  await withRole(env, 'owner', async page => {
    await openWir(page, refs.wir.id);
    // The reviewed file set is frozen from inspection, not only from closure.
    const frozen = await page.evaluate(async ({ origin, id, input }) => {
      const response = await fetch(`${origin}/api/quality/wirs/${id}/attachment`, {
        method: 'POST', credentials: 'include', headers: { 'content-type': 'application/json' }, body: JSON.stringify(input),
      });
      return { status: response.status, body: await response.json() };
    }, { origin: ORIGIN, id: refs.wir.id, input: {
      filename: PDF.name, content_type: PDF.mimeType, data_base64: PDF.buffer.toString('base64'),
    } });
    assert.equal(frozen.status, 409);
    assert.equal(frozen.body.code, 'QUALITY_WIR_EVIDENCE_FROZEN');
    await submitForm(page, page.locator('#modal [data-wir-form=close]'),
      { path: `/api/quality/wirs/${refs.wir.id}/events`, status: 200 });
    await page.locator('#modal .wir-status-closed').waitFor({ state: 'visible' });
    for (const kind of ['inspect', 'close', 'cancel', 'attachment']) {
      assert.equal(await page.locator(`#modal [data-wir-form="${kind}"]`).count(), 0);
    }
  });

  const wir = await env.db.get('SELECT * FROM quality_wirs WHERE id = ?', refs.wir.id);
  assert.equal(wir.display_number, 'WIR-0001');
  assert.equal(wir.status, 'closed');
  assert.equal(Number(wir.version), 3);
  assert.equal(wir.place_id, refs.placeId);
  assert.equal(wir.document_revision_id, refs.revisionId);
  assert.equal(wir.requested_by_id, env.owner.id);
  assert.equal(wir.inspector_id, env.editor.id);
  assert.ok(wir.inspected_at);
  assert.equal(wir.quality_ncr_id, null);
  const events = await env.db.all('SELECT * FROM quality_wir_events WHERE wir_id = ? ORDER BY version', wir.id);
  assert.deepEqual(events.map(row => [row.event, row.actor_id, Number(row.version)]), [
    ['requested', env.owner.id, 1], ['inspected', env.editor.id, 2], ['closed', env.owner.id, 3],
  ]);
  const audit = await env.db.all("SELECT * FROM audit_events WHERE entity_type = 'quality_wir' AND entity_id = ?", wir.id);
  assert.equal(audit.length, 3);
  assert.equal(audit.filter(row => row.action === 'create' && row.actor === env.owner.id).length, 1);
  assert.equal(audit.filter(row => row.action === 'update' && row.actor === env.editor.id).length, 1);
  assert.equal(audit.filter(row => row.action === 'update' && row.actor === env.owner.id).length, 1);
  const attachments = await env.db.all("SELECT * FROM attachments WHERE entity_type = 'quality_wir' AND entity_id = ?", wir.id);
  assert.equal(attachments.length, 0);
  assert.equal(Number((await env.db.get('SELECT count(*) AS count FROM quality_ncrs WHERE site_id = ?', env.site.id)).count), 0);
  console.log('PASS S1: owner creates place/document/issued revision/WIR-0001; editor passes; owner closes; frozen evidence, versioned events and audit verified');
}

async function s2(env) {
  const refs = {};
  await withRole(env, 'owner', async page => {
    const place = await createPlace(page, 'Synthetic S2 nonconformance building');
    Object.assign(refs, { placeId: place.id }, await createIssuedRevision(page, 'S2'));
    refs.ncr = await createNcr(page, refs, 'S2');
    await openNcr(page, refs.ncr.id);
    await ncrTransition(page, refs.ncr.id, 'issue', 'issued');
    const respond = page.locator('#modal [data-quality-form=respond]');
    await respond.locator('[name=disposition]').selectOption('rework');
    await respond.locator('[name=note]').fill('Synthetic S2 rework response from the owner');
    await submitForm(page, respond, { path: `/api/quality/ncrs/${refs.ncr.id}/events`, status: 200 });
    await page.locator('#modal .quality-status-response_recorded').waitFor({ state: 'visible' });
    assert.equal(await page.locator('#modal [data-quality-form=accept]').count(), 0);
    const selfAccept = await page.evaluate(async ({ origin, id }) => {
      const response = await fetch(`${origin}/api/quality/ncrs/${id}/events`, {
        method: 'POST', credentials: 'include', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ event: 'response_accepted', version: 3 }),
      });
      return { status: response.status, body: await response.json() };
    }, { origin: ORIGIN, id: refs.ncr.id });
    assert.equal(selfAccept.status, 409);
    assert.equal(selfAccept.body.code, 'QUALITY_NCR_SELF_ACCEPT');
  });
  await referenceRows(env, refs);

  await withRole(env, 'editor', async page => {
    await openNcr(page, refs.ncr.id);
    await ncrTransition(page, refs.ncr.id, 'accept', 'response_accepted');
    const upload = page.locator('#modal [data-quality-form=attachment]');
    await upload.locator('[name=file]').setInputFiles(PDF);
    await submitForm(page, upload, { path: `/api/quality/ncrs/${refs.ncr.id}/attachment`, status: 201 });
    await page.locator('#modal [data-quality-form=verify]').waitFor({ state: 'visible' });
    assert.equal(await page.locator('#modal .quality-attachments .quality-file').count(), 1);
  });

  await withRole(env, 'owner', async page => {
    await openNcr(page, refs.ncr.id);
    const verify = page.locator('#modal [data-quality-form=verify]');
    await verify.locator('[name=resolutionEvidenceNote]').fill('Synthetic self-verification must be refused');
    const denied = await writeResponse(page, { path: `/api/quality/ncrs/${refs.ncr.id}/events`, status: 409 },
      () => verify.locator('[type=submit]').click());
    assert.equal(denied.code, 'QUALITY_NCR_SELF_VERIFY');
    await page.locator('#modal .quality-status-response_accepted').waitFor({ state: 'visible' });
  });

  await withRole(env, 'editor', async page => {
    await openNcr(page, refs.ncr.id);
    const verify = page.locator('#modal [data-quality-form=verify]');
    await verify.locator('[name=resolutionEvidenceNote]').fill('Synthetic S2 independently verified correction evidence');
    await submitForm(page, verify, { path: `/api/quality/ncrs/${refs.ncr.id}/events`, status: 200 });
    await page.locator('#modal .quality-status-resolution_verified').waitFor({ state: 'visible' });
  });

  const ncrAuditBeforeWir = await env.db.all(`SELECT * FROM audit_events
    WHERE (entity_type = 'quality_ncr' AND entity_id = ?)
       OR (entity_type = 'quality_ncr_response' AND entity_id IN (
         SELECT id FROM quality_ncr_responses WHERE ncr_id = ?))`, refs.ncr.id, refs.ncr.id);
  await withRole(env, 'owner', async page => {
    await openNcr(page, refs.ncr.id);
    await ncrTransition(page, refs.ncr.id, 'close', 'closed');
    refs.wir = await createWir(page, refs, 'S2-failed');
  });

  await withRole(env, 'editor', async page => {
    await openWir(page, refs.wir.id);
    await inspectWir(page, refs.wir, {
      outcome: 'failed', note: 'Synthetic S2 failed inspection linked to resolved NCR', ncrId: refs.ncr.id,
    });
    await hasText(page.locator('#modal .quality-meta'), refs.ncr.displayNumber);
    for (const kind of ['inspect', 'close', 'cancel', 'attachment']) {
      assert.equal(await page.locator(`#modal [data-wir-form="${kind}"]`).count(), 0);
    }
  });

  const ncr = await env.db.get('SELECT * FROM quality_ncrs WHERE id = ?', refs.ncr.id);
  assert.equal(ncr.status, 'closed');
  assert.equal(Number(ncr.version), 7);
  assert.equal(ncr.place_id, refs.placeId);
  assert.equal(ncr.document_revision_id, refs.revisionId);
  assert.equal(ncr.accepted_by_id, env.editor.id);
  assert.equal(ncr.resolution_verified_by_id, env.editor.id);
  assert.equal(ncr.closed_by_id, env.owner.id);
  assert.ok(ncr.accepted_at && ncr.resolution_verified_at && ncr.closed_at);
  assert.equal(ncr.current_response_id, ncr.accepted_response_id);
  const responses = await env.db.all('SELECT * FROM quality_ncr_responses WHERE ncr_id = ?', ncr.id);
  assert.equal(responses.length, 1);
  assert.equal(Number(responses[0].seq), 1);
  assert.equal(responses[0].response_by_id, env.owner.id);
  const ncrEvents = await env.db.all('SELECT * FROM quality_ncr_events WHERE ncr_id = ? ORDER BY version', ncr.id);
  assert.deepEqual(ncrEvents.map(row => [row.event, Number(row.version)]), [
    ['issued', 2], ['response_recorded', 3], ['response_accepted', 4], ['resolution_verified', 6], ['closed', 7],
  ]);
  const evidence = await env.db.all("SELECT * FROM attachments WHERE entity_type = 'quality_ncr' AND entity_id = ?", ncr.id);
  assert.equal(evidence.length, 1);
  assert.equal(evidence[0].content_sha256, PDF_SHA256);
  assert.equal(Number(evidence[0].size), PDF.buffer.length);
  const ncrAudit = await env.db.all(`SELECT * FROM audit_events
    WHERE (entity_type = 'quality_ncr' AND entity_id = ?)
       OR (entity_type = 'quality_ncr_response' AND entity_id IN (
         SELECT id FROM quality_ncr_responses WHERE ncr_id = ?))`, ncr.id, ncr.id);
  assert.equal(ncrAudit.filter(row => row.entity_type === 'quality_ncr' && row.action === 'create').length, 1);
  assert.equal(ncrAudit.filter(row => row.entity_type === 'quality_ncr' && row.action === 'update').length, 4);
  assert.equal(ncrAudit.filter(row => row.entity_type === 'quality_ncr_response' && row.action === 'create').length, 1);
  assert.equal(ncrAudit.length, ncrAuditBeforeWir.length + 1, 'only NCR closure adds audit after the pre-WIR snapshot');

  const wir = await env.db.get('SELECT * FROM quality_wirs WHERE id = ?', refs.wir.id);
  assert.equal(wir.status, 'failed');
  assert.equal(Number(wir.version), 2);
  assert.equal(wir.quality_ncr_id, ncr.id);
  assert.equal(wir.place_id, refs.placeId);
  assert.equal(wir.document_revision_id, refs.revisionId);
  assert.equal(wir.requested_by_id, env.owner.id);
  assert.equal(wir.inspector_id, env.editor.id);
  const wirEvents = await env.db.all('SELECT * FROM quality_wir_events WHERE wir_id = ? ORDER BY version', wir.id);
  assert.deepEqual(wirEvents.map(row => [row.event, row.actor_id]), [
    ['requested', env.owner.id], ['inspected', env.editor.id],
  ]);
  assert.equal((await env.db.all("SELECT * FROM audit_events WHERE entity_type = 'quality_wir' AND entity_id = ?", wir.id)).length, 2);
  assert.equal(Number((await env.db.get('SELECT count(*) AS count FROM quality_ncrs WHERE site_id = ?', env.site.id)).count), 1);
  const columns = await env.db.all('PRAGMA table_info(quality_ncrs)');
  assert.deepEqual(columns.map(column => column.name).filter(name => ['wir_id', 'quality_wir_id'].includes(name)), []);
  console.log('PASS S2: issued NCR response has independent accept/verify/close and evidence; self-review refused; failed WIR links NCR only on the WIR');
}

async function run() {
  const args = process.argv.slice(2);
  assert.ok(args.length <= 1 && ['--case=all', '--case=s1', '--case=s2'].includes(args[0] || '--case=all'),
    'Usage: node tests/browser-quality.cjs [--case=all|--case=s1|--case=s2]');
  const selected = (args[0] || '--case=all').slice('--case='.length);
  freezeServerDay();
  const env = await setup();
  try {
    if (selected === 'all' || selected === 's1') await s1(env);
    if (selected === 'all' || selected === 's2') await s2(env);
  } finally {
    await env.browser.close();
    await new Promise(resolve => env.server.close(resolve));
    await env.db.close();
  }
}

run().catch(error => { console.error(error); process.exitCode = 1; });
