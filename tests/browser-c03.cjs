const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { once } = require('node:events');
const { createHash, randomUUID } = require('node:crypto');
const { tmpdir } = require('node:os');

const ORIGIN = 'https://siteassistant.asassi.cloud';
const API_ORIGIN = 'https://api.siteassistant.asassi.cloud';
const STORY = 'C03 night installation';
const CREW = 'Synthetic night crew';
const SECTION = 'C03 night work section';
const IMPEDIMENT = 'C03 access impediment';
const DAY = '2026-11-18T12:00:00.000Z';
const appRoot = path.resolve(__dirname, '../app');

async function hasText(locator, value) {
  const match = locator.filter({ hasText: value });
  await match.waitFor({ state: 'visible' });
  assert.ok((await match.textContent()).includes(value), `Missing text: ${value}`);
}
async function absent(locator) { assert.equal(await locator.count(), 0); }
async function closeModal(page) {
  if (await page.locator('#modal').isVisible()) {
    await page.locator('#modal .modal-header [data-command=close-modal]').click();
    await page.locator('#modal').waitFor({ state: 'hidden' });
  }
}
async function go(page, view) {
  await closeModal(page);
  if (new URL(page.url()).hash === `#${view}`) return;
  // This case exercises the C03 data flow, not every navigation affordance.
  // Change the hash directly so desktop/mobile menus cannot change the route.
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
  const select = page.getByRole('combobox', { name: 'Cantiere', exact: true });
  const label = page.locator('label[for=site-select]');
  assert.equal(await select.getAttribute('id'), 'site-select');
  assert.ok(await label.isVisible());
  await label.click();
  assert.ok(await select.evaluate(node => node === document.activeElement));
  assert.ok((await select.boundingBox()).height >= 44);
}
async function noOverflow(page) {
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    `Horizontal document overflow at ${page.viewportSize().width}px`);
}

async function setup() {
  const { openDb } = await import('../server/db.mjs');
  const { createServer } = await import('../server/http.mjs');
  const { seed } = await import('../server/seed.mjs');
  const { provisionDemoFixture, withDemoEnvironment } = await import('./helpers/demo-seed.mjs');
  const { apply } = await import('../server/seed-demo.mjs');
  const { saveModuleAccess } = await import('../server/module-access.mjs');
  const { MemoryObjectStorage } = await import('./helpers/object-storage.mjs');
  const db = await openDb(':memory:', { driver: 'sqlite' });
  let server, browser;
  try {
    await seed(db, { environment: 'test' });
    // As in browser-wbs: seed-demo owns this overlapping synthetic diary slot.
    await db.run("DELETE FROM diary WHERE site_id IN (SELECT id FROM sites WHERE code = 'FITT-01') AND operational_date = '2026-11-06'");
    await provisionDemoFixture(db);
    await withDemoEnvironment(() => apply(db));
    const site = await db.get("SELECT * FROM sites WHERE code = 'FITT-03'");
    const owner = await db.get('SELECT id FROM users WHERE email = ?', 'owner@example.invalid');
    for (const role of ['editor', 'verifier']) {
      const member = await db.get('SELECT id FROM users WHERE email = ?', `${role}@example.invalid`);
      await saveModuleAccess(db, { siteId: site.id, memberId: member.id, module: 'workforce_names', allowed: true }, owner);
    }
    const other = await db.get("SELECT * FROM sites WHERE code = 'FITT-05'");
    const task = await db.get('SELECT * FROM tasks WHERE site_id = ? AND title = ?', site.id, STORY);
    const progress = await db.get('SELECT * FROM site_progress_items WHERE site_id = ? AND description = ?', site.id, STORY);
    const deviation = await db.get('SELECT * FROM deviations WHERE site_id = ? AND title = ?', site.id, IMPEDIMENT);
    assert.ok(task && progress && deviation, 'Synthetic C03 story must be seeded');
    assert.equal(task.status, 'blocked');
    assert.equal(task.wbs_id, progress.wbs_id);
    server = createServer(db, { authBypassUser: '', production: false, staticDir: null,
      mailer: async () => { throw new Error('Unexpected mail in synthetic browser test'); },
      storage: new MemoryObjectStorage() });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined,
      headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
    return { db, server, browser, site, other, task, progress, deviation,
      apiUrl: `http://127.0.0.1:${server.address().port}` };
  } catch (error) {
    await browser?.close();
    if (server?.listening) await new Promise(resolve => server.close(resolve));
    await db.close();
    throw error;
  }
}

async function session(env, viewport, { mobile = false, loseInspectionResponse = false } = {}) {
  // A loaded page can queue diary writes in IndexedDB without a service worker.
  // Blocking workers keeps every request inside this local-only routing boundary;
  // the offline case tests the visible sync path, not shell caching or reload offline.
  const context = await env.browser.newContext({ viewport, isMobile: mobile, hasTouch: mobile,
    serviceWorkers: 'block', locale: 'it-IT', timezoneId: 'UTC' });
  const initial = await context.storageState({ indexedDB: true });
  assert.deepEqual(initial, { cookies: [], origins: [] });
  await context.addInitScript(() => {
    window.c03InitialStorage = { local: localStorage.length, session: sessionStorage.length };
  });
  let disconnected = false;
  const reads = [], errors = [], unexpected = [];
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
      if (disconnected) return route.abort('internetdisconnected');
      // No redirect may leave the loopback backend. Never fetch the requested URL.
      const response = await route.fetch({ url: `${env.apiUrl}${url.pathname}${url.search}`,
        headers: { ...request.headers(), origin: ORIGIN }, maxRedirects: 0 });
      assert.ok(response.status() < 300 || response.status() >= 400, 'Unexpected API redirect');
      if (loseInspectionResponse && url.pathname === '/api/hse/inspections' && request.method() === 'POST') {
        assert.equal(response.status(), 201);
        loseInspectionResponse = false;
        return route.abort('failed');
      }
      const mediaType = response.headers()['content-type']?.split(';', 1)[0].trim().toLowerCase();
      if (request.method() === 'GET' && response.ok() &&
          (mediaType === 'application/json' || mediaType?.endsWith('+json'))) {
        reads.push({ pathname: url.pathname, query: url.searchParams.toString(),
          hash: new URL(page.url()).hash, body: await response.json() });
      }
      return route.fulfill({ response });
    }
    if (url.origin !== ORIGIN) return route.abort('blockedbyclient');
    const file = url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname.slice(1));
    // Explicit local shell allowlist, including self-hosted fonts; all else is aborted.
    const shell = ['index.html', 'app.mjs', 'api.mjs', 'webauthn-client.mjs', 'domain.mjs', 'hse-permissions.mjs',
      'dashboard-layout.mjs', 'offline.mjs', 'i18n.mjs', 'language.mjs', 'places-ui.mjs', 'place-selector.mjs', 'task-locations-ui.mjs', 'attachment-evidence-ui.mjs',
      'assets-ui.mjs', 'registry-ui.mjs', 'areas-ui.mjs',
      'styles.css', 'fonts.css', 'manifest.webmanifest', 'assets/logo.svg'];
    if (!shell.includes(file) && !/^assets\/fonts\/[a-z0-9-]+\.woff2$/.test(file)) return route.abort('blockedbyclient');
    const contentType = ({ '.html': 'text/html', '.css': 'text/css', '.mjs': 'text/javascript',
      '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' })[path.extname(file)];
    return route.fulfill({ contentType, body: await fs.readFile(path.join(appRoot, file)) });
  });
  await page.goto(`${ORIGIN}/#today`);
  assert.deepEqual(await page.evaluate(() => window.c03InitialStorage), { local: 0, session: 0 });
  return { context, page, reads, errors, unexpected,
    setOffline: async value => { disconnected = value; await context.setOffline(value); },
    check: () => { assert.deepEqual(errors, [], 'Page errors'); assert.deepEqual(unexpected, [], 'External requests'); } };
}

async function openTask(page, env) {
  await go(page, 'tasks');
  const card = page.locator(`[data-command=detail][data-id="${env.task.id}"]`).first();
  if (!(await card.isVisible())) {
    // On phones the board is an accordion and only the first status is open.
    const group = page.locator('.board-status').filter({ has: page.locator(`[data-command=detail][data-id="${env.task.id}"]`) }).first();
    if (await group.count()) await group.locator('summary').click();
  }
  await card.click();
  await hasText(page.locator('#modal'), STORY);
  await hasText(page.locator('#modal .notebook-state'), 'Bloccata');
  await hasText(page.locator('#modal .detail-grid'), SECTION);
  await hasText(page.locator('#modal .detail-grid'), 'C03');
}
async function openWbs(page, env, writable) {
  await go(page, 'wbs');
  await hasText(page.locator('#main .wbs-tree'), SECTION);
  await page.locator(`[data-command=wbs-edit][data-id="${env.task.wbs_id}"]`).click();
  const input = page.locator('#wbs-form [name=description]');
  await input.waitFor({ state: 'visible' });
  assert.equal(await input.inputValue(), SECTION);
  assert.equal(await input.isEditable(), writable);
  assert.equal(await page.locator('#wbs-form fieldset').evaluate(el => el.disabled), !writable);
  await absent(page.locator('[data-wbs-source] input'));
  assert.equal(await page.locator('#wbs-form [type=submit]').count(), writable ? 1 : 0);
}
async function openProgress(page, env) {
  await go(page, 'progress');
  await page.locator(`[data-command=core-detail][data-module=progress][data-id="${env.progress.id}"]`).click();
  await hasText(page.locator('#modal .core-details'), STORY);
  await hasText(page.locator('#modal .core-details'), SECTION);
  assert.equal(await page.locator('#modal progress').getAttribute('value'), '25');
  await hasText(page.locator('#modal .core-progress'), '25%');
  const booked = page.locator('#modal .core-details > div').filter({ has: page.locator('dt', { hasText: 'Ore prenotate in app' }) });
  assert.equal((await booked.locator('dd').textContent()).trim(), '6');
  const planned = page.locator('#progress-hours-form [name=planned_hours]');
  await planned.waitFor({ state: 'visible' });
  assert.equal(await planned.inputValue(), '32');
}
async function setDiaryDate(page, date) {
  const [year, month, day] = date.split('-');
  const display = `${day}/${month}/${year}`;
  await page.locator('#report-date').fill(display);
  await page.locator('#report-date').dispatchEvent('change');
  assert.equal(await page.locator('#report-date').inputValue(), display);
}
async function readDiary(page) {
  await go(page, 'diary');
  await setDiaryDate(page, '2026-11-16');
  const night = page.locator('.diary-entry').filter({ hasText: 'Install C03 section' });
  await hasText(night, 'Turno notturno');
  for (const value of ['Install C03 section', 'C03: six hours booked against the linked progress item',
    'C03 access clearance awaited', 'Resume C03 after clearance']) await hasText(night, value);
}
async function readPath(s, env) {
  const { page, reads } = s;
  assert.equal(new URL(page.url()).hash, '#today');
  const row = page.locator(`[data-command=today-open][data-kind=deviation][data-id="${env.deviation.id}"]`);
  await hasText(page.locator('.today-content'), IMPEDIMENT);
  // Await complete Today resources before opening any module (cold-cache regression).
  await page.waitForFunction(() => document.querySelector('#main').getAttribute('aria-busy') === 'false' &&
    [...document.querySelectorAll('.today-resource-states > p[role=status]')].every(el => !el.textContent.includes('Caricamento')));
  for (const [pathname, id] of [['/api/deviations', env.deviation.id], ['/api/site-progress', env.progress.id], ['/api/tasks', env.task.id]]) {
    assert.ok(reads.some(read => read.pathname === pathname && read.hash === '#today' &&
      Array.isArray(read.body) && read.body.some(item => item.id === id)), `Today did not load ${pathname} with C03`);
  }
  assert.equal(await row.count(), 1);
  await noOverflow(page);
  await row.click();
  await hasText(page.locator('#modal [data-detail-panel=data]'), 'Synthetic access clearance awaited');
  assert.equal(new URL(page.url()).hash, '#today');
  await hasText(page.locator('#modal [data-detail-panel=data]'), 'DEMO-C03');
  await page.locator('[data-command=detail-tab][data-panel=refs]').click();
  // The UI renders linked task IDs as text, rather than task titles or links.
  await hasText(page.locator('#modal [data-detail-panel=refs]'), `Attività: ${env.task.id}`);
  await noOverflow(page);
  await openTask(page, env); await noOverflow(page);
  await openWbs(page, env, true); await noOverflow(page);
  await openProgress(page, env); await noOverflow(page);
  await go(page, 'bookings');
  const booking = page.locator('#main tbody tr').filter({ hasText: STORY });
  await hasText(booking, CREW);
  assert.equal((await booking.locator('td').nth(2).textContent()).trim(), '6,0');
  await noOverflow(page);
  await readDiary(page); await noOverflow(page);
  // No re-selection after reload: assert the actual selected site and story.
  await page.reload();
  await page.waitForFunction(() => document.querySelector('#site-select')?.options.length > 0 && !document.querySelector('#site-select').disabled);
  assert.equal(await page.locator('#site-select').inputValue(), env.site.id, 'Selected site changed after reload');
  await readDiary(page);
  await openTask(page, env);
  await openProgress(page, env);
  await closeModal(page);
  await selectSite(page, env.other);
  await go(page, 'wbs');
  await hasText(page.locator('#main .wbs-tree'), 'Tratta C03 del secondo cantiere');
  assert.ok(!(await page.locator('#main').textContent()).includes(SECTION));
  await absent(page.locator(`[data-command=wbs-edit][data-id="${env.task.wbs_id}"]`));
  await go(page, 'tasks');
  await page.locator('#task-results').waitFor({ state: 'visible' });
  await absent(page.locator(`[data-command=detail][data-id="${env.task.id}"]`));
  assert.ok(!(await page.locator('#main').textContent()).includes(STORY));
  await go(page, 'progress');
  await page.locator('#main[aria-busy=true]').waitFor({ state: 'hidden' });
  await page.locator('#main .core-view').waitFor({ state: 'visible' });
  await absent(page.locator(`[data-command=core-detail][data-id="${env.progress.id}"]`));
  assert.ok(!(await page.locator('#main').textContent()).includes(STORY));
  await go(page, 'diary'); await setDiaryDate(page, '2026-11-16');
  await absent(page.locator('.diary-entry').filter({ hasText: 'Install C03 section' }));
  assert.ok(!(await page.locator('#main').textContent()).includes('C03: six hours'));
  await selectSite(page, env.site);
  await readDiary(page); await openTask(page, env); await openWbs(page, env, true); await openProgress(page, env);
  await noOverflow(page);
}

async function online(env) {
  for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
    const s = await session(env, viewport);
    try {
      await signIn(s.page, 'owner', env.site);
      await readPath(s, env);
      s.check();
    } finally { await s.context.close(); }
  }
  for (const role of ['editor', 'verifier', 'viewer']) {
    const s = await session(env, { width: 1440, height: 900 });
    try {
      await signIn(s.page, role, env.site);
      const writable = role === 'editor';
      await openTask(s.page, env);
      await openWbs(s.page, env, writable);
      await closeModal(s.page);
      assert.equal(await s.page.locator('[data-command=wbs-create]').count(), writable ? 1 : 0);
      if (writable) {
        await s.page.locator('[data-command=wbs-create]').click();
        assert.ok(await s.page.locator('#wbs-form [name=wbs_code]').isEditable());
        assert.ok(await s.page.locator('#wbs-form [name=description]').isEditable());
        await closeModal(s.page);
      }
      await go(s.page, 'bookings');
      const rows = s.page.locator('#main tbody tr');
      if (role === 'viewer') {
        const denied = await s.page.evaluate(async url => {
          const response = await fetch(url, { credentials: 'include' });
          return { status: response.status, code: (await response.json()).code };
        }, `${API_ORIGIN}/api/time-bookings?site_id=${env.site.id}`);
        assert.deepEqual(denied, { status: 403, code: 'MODULE_FORBIDDEN' });
        await s.page.locator('#workforce-summary-form').waitFor({ state: 'visible' });
        await s.page.locator('#main .core-view').waitFor({ state: 'visible' });
        await absent(s.page.locator('#main .core-day'));
        await absent(rows.filter({ hasText: STORY }));
        await absent(rows.filter({ hasText: CREW }));
      } else {
        await hasText(rows.filter({ hasText: STORY }), CREW);
      }
      assert.equal(await s.page.locator('#booking-form').count(), writable ? 1 : 0);
      if (writable) assert.ok(await s.page.locator('#booking-form [name=hours]').isEditable());
      await go(s.page, 'diary'); await setDiaryDate(s.page, '2026-11-16');
      await hasText(s.page.locator('.diary-entry').filter({ hasText: 'Install C03 section' }), 'Turno notturno');
      if (role === 'viewer') await absent(s.page.locator('[data-command=new-entry]'));
      s.check();
    } finally { await s.context.close(); }
  }
  const asset = await onlineInspections(env);
  await onlineFindings({ ...env, asset });
  await onlineReview({ ...env, asset });
  console.log('PASS online: C03 cold Today → deviation/task → WBS → progress → bookings → night diary; reload, site isolation, 1440×900/390×844; named bookings visible to owner/editor/verifier; viewer sees summary and gets 403 MODULE_FORBIDDEN from bookings API');
}

async function onlineInspections(env) {
  const { createTemplate } = await import('../server/hse-templates.mjs');
  const asset = await env.db.get('SELECT * FROM hse_assets WHERE site_id = ? AND code = ?', env.site.id, 'GRU-T04');
  const owner = await env.db.get('SELECT id FROM users WHERE email = ?', 'owner@example.invalid');
  assert.ok(asset && owner, 'Synthetic HSE fixture must be seeded');
  // Supply a versioned checklist in this test's in-memory database.
  const template = await createTemplate(env.db, {
    siteId: env.site.id, code: asset.template_code, kind: 'tool', category: 'lifting', intervalMonths: 6,
    title: 'Synthetic C03 inspection', reference: 'Synthetic reference', source: 'Synthetic fixture',
    items: [
      { code: 'critical_check', label: 'Synthetic critical check', critical: true, evidenceRequiredOn: 'not_ok, not_verified' },
      { code: 'failed_check', label: 'Synthetic non-compliant check', critical: false },
      { code: 'na_check', label: 'Synthetic applicability check', naRequiresReason: true, critical: false },
      { code: 'passed_check', label: 'Synthetic compliant check', critical: false },
    ],
  }, owner);
  const png = { name: 'synthetic-condition.png', mimeType: 'image/png',
    buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAABgAAAAQCAIAAACDRijCAAAAVElEQVR4nJ3MSQ0AIBADQPQghQSHOMIDWviSZY+2ybyn9TleZy9NM5F8OZF2+ZFwhRF7ZRF1FRF+1RF4QRFyoVF5EVF+cVFy0VF0KZF7idF/6ZG5LpNuOH/8kacTAAAAAElFTkSuQmCC', 'base64') };
  const expectedHash = createHash('sha256').update(png.buffer).digest('hex');

  for (const { width, height, role, denyEvidence = false, loseCreate = false } of [
    { width: 360, height: 640, role: 'editor' },
    { width: 390, height: 844, role: 'owner', denyEvidence: true },
    { width: 1440, height: 900, role: 'owner', loseCreate: true },
  ]) {
    const mobile = width < 520;
    const s = await session(env, { width, height }, { mobile, loseInspectionResponse: loseCreate });
    const { page } = s;
    const marker = `Synthetic C03 inspector ${width}`;
    const savedRows = () => env.db.all('SELECT * FROM hse_inspections WHERE asset_id = ? AND performed_by = ?', asset.id, marker);
    const created = [], uploads = [], links = [];
    page.on('request', request => {
      const pathname = new URL(request.url()).pathname;
      if (pathname === '/api/hse/inspections' && request.method() === 'POST') created.push(request);
      if (pathname === '/api/attachments' && request.method() === 'POST') uploads.push(request);
      if (pathname.endsWith('/evidence') && request.method() === 'PATCH') links.push(request);
    });
    if (denyEvidence) {
      for (const [match, method, message] of [
        ['**/api/attachments', 'POST', 'Synthetic upload denied'],
        ['**/api/hse/inspections/*/evidence', 'PATCH', 'Synthetic link denied'],
      ]) {
        let denyNext = true;
        await page.route(match, route => {
          if (!denyNext || route.request().method() !== method) return route.fallback();
          denyNext = false;
          return route.fulfill({ status: 403, json: { code: 'FORBIDDEN', error: message },
            headers: { 'access-control-allow-origin': ORIGIN, 'access-control-allow-credentials': 'true' } });
        });
      }
    }
    try {
      await signIn(page, role, env.site);
      await go(page, 'hse');
      await page.locator('[data-command=hse-view][data-value=register]').click();
      assert.equal(await page.locator('[data-command=hse-view][data-value=register]').getAttribute('aria-pressed'), 'true');
      await page.locator('[data-command=hse-view][data-value=inspections]').click();
      await page.locator(`[data-module=hseAssets][data-id="${asset.id}"]`).click();
      await page.locator('[data-command=hse-inspection-new]').click();
      const form = page.locator('#hse-inspection-form');
      const rows = form.locator('[data-inspection-row]:visible');
      const next = form.locator('[data-step="1"]'), previous = form.locator('[data-step="-1"]');
      const submit = form.locator('[type=submit]');
      const progress = form.locator('#hse-inspection-progress');
      const fit = async () => {
        await noOverflow(page);
        assert.ok(await page.locator('#modal').evaluate(dialog => {
          const scroller = dialog.querySelector('.hse-form-scroll');
          return dialog.scrollWidth <= dialog.clientWidth + 1 && scroller.scrollWidth <= scroller.clientWidth + 1;
        }), `Inspection overflow at ${width}px`);
        await page.waitForFunction(() => {
          const save = document.querySelector('#hse-inspection-form [type=submit]').getBoundingClientRect();
          const { height, offsetTop } = visualViewport;
          return save.height >= 44 && save.top >= offsetTop && save.bottom <= offsetTop + height + 1;
        });
      };
      const touchSize = async controls => {
        const sizes = await controls.evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().toJSON()));
        assert.ok(sizes.length && sizes.every(box => box.width >= 44 && box.height >= 44));
      };
      await form.locator('[name=performedBy]').fill(marker);
      await hasText(progress, '0 di 4');
      await absent(rows);
      assert.ok(await submit.isDisabled());
      for (const [index, result] of ['not_verified', 'not_ok', 'na', 'ok'].entries()) {
        await next.click();
        await rows.waitFor({ state: 'visible' });
        assert.equal(await rows.count(), 1);
        assert.equal(await rows.getAttribute('data-inspection-row'), String(index));
        assert.ok(await rows.locator('h3').evaluate(heading => document.activeElement === heading));
        await hasText(progress, `${index} di 4`);
        const choices = rows.locator('[data-result]');
        assert.deepEqual(await choices.allTextContents(), ['Conforme', 'Non conforme', 'N.A.', 'Non verificato']);
        await touchSize(choices);
        await touchSize(form.locator('.hse-form-footer button:visible'));
        await fit();
        if (index === 0) {
          // Starting from the focused heading, the first Tab goes to the first answer.
          await page.keyboard.press('Tab');
          assert.equal(await page.locator(':focus').getAttribute('data-result'), 'ok');
        }
        const choice = rows.locator(`[data-result=${result}]`);
        await choice.click();
        assert.equal(await choice.getAttribute('aria-pressed'), 'true');
        assert.equal(await rows.locator('[data-result]:visible').count(), 4);
        assert.equal(await rows.locator('[data-result][aria-pressed=true]').count(), 1);
        await hasText(progress, `${index + 1} di 4`);
        const input = rows.locator('[data-inspection-photo]');
        if (index === 0) {
          await hasText(rows.locator('h3'), 'Critico');
          await hasText(rows.locator('[data-critical-unverified]'), 'Controlli critici non verificati');
          assert.ok(!(await rows.locator('[data-inspection-note]').isVisible()));
          await hasText(rows.locator('.hse-check-photo'), 'Evidenza fotografica richiesta');
          assert.equal(await input.getAttribute('accept'), 'image/*');
          assert.equal(await input.getAttribute('capture'), 'environment');
          await input.setInputFiles({ name: 'synthetic.txt', mimeType: 'text/plain', buffer: Buffer.from('Synthetic text') });
          await hasText(rows.locator('[data-photo-error]'), 'Scegli un’immagine');
          await input.setInputFiles(png);
          await hasText(rows.locator('.hse-photo-preview'), png.name);
          await hasText(rows.locator('[data-photo-picker-label]'), 'Sostituisci foto');
          await rows.locator('.hse-photo-preview [data-command=hse-inspection-remove-photo]').click();
          assert.ok(!(await rows.locator('.hse-photo-preview').isVisible()));
          await input.setInputFiles(png);
          await previous.click();
          await absent(rows);
          await next.click();
          assert.equal(await rows.locator('[data-result=not_verified]').getAttribute('aria-pressed'), 'true');
          await hasText(rows.locator('.hse-photo-preview'), png.name);
          await rows.locator('.hse-photo-preview img').evaluate(image => image.decode());
          if (mobile) await page.screenshot({ path: path.join(tmpdir(), `siteassistant-c03b-inspection-${width}.png`) });
        } else {
          assert.ok(!(await input.isVisible()));
        }
      }
      await next.click();
      const review = form.locator('#hse-inspection-missing');
      const declared = form.locator('[name=outcome]');
      await declared.selectOption('fail');
      await hasText(review, 'Aggiungi una nota');
      assert.ok(await submit.isDisabled());
      assert.equal(await form.locator('#hse-inspection-computed').textContent(), '—');
      await previous.click();
      await previous.click();
      const reason = rows.locator('[data-inspection-note]');
      assert.equal(await reason.getAttribute('required'), '');
      await reason.fill('Synthetic reason for N/A');
      if (mobile) {
        await page.setViewportSize({ width, height: height - 240 });
        await fit();
        await page.setViewportSize({ width, height });
      }
      await next.click();
      await next.click();
      await hasText(form.locator('#hse-inspection-computed'), 'Non conforme');
      await hasText(review, 'Controlli critici non verificati');
      await declared.selectOption('pass');
      await hasText(review, 'L’esito dichiarato deve corrispondere');
      assert.ok(await submit.isDisabled());
      assert.equal(created.length, 0);
      await declared.selectOption('fail');
      assert.ok(await submit.isEnabled());
      await fit();
      if (!mobile) await page.screenshot({ path: path.join(tmpdir(), `siteassistant-c03b-inspection-${width}.png`) });

      await submit.click();
      if (loseCreate) {
        await hasText(form.locator('.form-error'), 'Il salvataggio non è stato confermato');
        assert.equal((await savedRows()).length, 1);
        await submit.click();
      }
      if (denyEvidence) {
        const evidence = page.locator('#hse-inspection-evidence-form');
        await hasText(evidence.locator('.form-error'), 'Synthetic upload denied');
        await hasText(evidence.locator('[data-evidence-missing=true]'), 'Evidenza mancante');
        assert.equal((await savedRows()).length, 1);
        assert.equal(created.length, 1);
        await evidence.getByRole('button', { name: 'Riprova le evidenze mancanti' }).click();
        await hasText(evidence.locator('.form-error'), 'Synthetic link denied');
        await hasText(evidence.locator('[data-photo-upload]'), expectedHash);
        assert.equal(uploads.length, 2);
        await evidence.getByRole('button', { name: 'Riprova le evidenze mancanti' }).click();
      }
      await page.locator('#modal').waitFor({ state: 'hidden' });
      const [saved, ...duplicates] = await savedRows();
      assert.ok(saved);
      assert.equal(duplicates.length, 0);
      assert.equal(saved.template_id, template.id);
      assert.equal(saved.template_version, template.version);
      assert.equal(saved.computed_outcome, 'fail');
      assert.equal(created.length, loseCreate ? 2 : 1);
      const key = created[0].headers()['idempotency-key'];
      assert.match(key, /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/);
      for (const request of created) {
        const body = request.postDataJSON();
        assert.equal(request.headers()['idempotency-key'], key);
        assert.equal(body.templateId, template.id);
        assert.equal(body.templateVersion, template.version);
        assert.deepEqual(body.items.map(item => item.result), ['not_verified', 'not_ok', 'na', 'ok']);
        assert.deepEqual(body, created[0].postDataJSON());
      }
      assert.equal(uploads.length, denyEvidence ? 2 : 1);
      for (const request of uploads) {
        const input = request.postDataJSON();
        assert.equal(input.entity_type, 'hse_inspection');
        assert.equal(input.entity_id, saved.id);
        assert.equal(input.filename, png.name);
      }
      const detail = page.locator(`#hse-inspection-${saved.id}`);
      await hasText(detail.locator('[data-evidence-missing=false]'), expectedHash);
      const wire = [...s.reads].reverse().find(read => read.pathname === `/api/hse/inspections/${saved.id}` &&
        read.body.items.some(item => item.evidence_attachment_id))?.body;
      assert.ok(wire, 'Expected refreshed inspection detail with linked evidence');
      const proof = wire.items.find(item => item.item_code === 'critical_check');
      assert.equal(proof.evidence_missing, false);
      assert.equal(links.length, denyEvidence ? 2 : 1);
      for (const request of links) assert.deepEqual(request.postDataJSON(), {
        items: [{ code: 'critical_check', attachmentId: proof.evidence_attachment_id }],
      });
      const files = await env.db.all('SELECT id, content_sha256 FROM attachments WHERE entity_type = ? AND entity_id = ?', 'hse_inspection', saved.id);
      assert.deepEqual(files.map(({ id, content_sha256 }) => ({ id, content_sha256 })), [{ id: proof.evidence_attachment_id, content_sha256: expectedHash }]);
      assert.ok(!(await detail.textContent()).includes('attachments/'));
      await noOverflow(page);
      s.check();
    } finally { await s.context.close(); }
  }
  console.log('PASS C03b online: four outcomes, template pin, create replay, upload and link recovery at 360×640, 390×844 and 1440×900');
  return asset;
}

async function onlineFindings(env) {
  const { db, site, asset } = env;
  const inspection = await db.get(`SELECT id FROM hse_inspections WHERE site_id = ? AND asset_id = ?
    ORDER BY performed_on DESC, created_at DESC, id DESC LIMIT 1`, site.id, asset.id);
  assert.ok(inspection, 'GRU-T04 needs a saved inspection');
  const preferred = await db.get(`SELECT item_code FROM hse_inspection_items WHERE inspection_id = ?
    AND result IN ('not_ok', 'not_verified') ORDER BY position LIMIT 1`, inspection.id);
  assert.ok(preferred, 'The newest inspection needs an eligible finding item');

  const observation = 'Synthetic browser finding';
  const danger = 'Synthetic immediate danger';
  const correction = 'Browser correction';
  const verification = 'Browser verification';
  const recurrence = 'Browser recurrence';
  const findingsRows = () => db.all('SELECT * FROM inspection_findings WHERE inspection_id = ? ORDER BY revision', inspection.id);
  const findingsSection = page => page.locator(`#hse-inspection-${inspection.id} .hse-findings`);
  const eventCount = async () => (await db.get('SELECT count(*) AS count FROM hse_events')).count;
  const taskCount = async () => (await db.get("SELECT count(*) AS count FROM tasks WHERE kind = 'corrective'")).count;

  async function openLatestFindings(page) {
    await go(page, 'hse');
    await page.locator('[data-command=hse-view][data-value=inspections]').click();
    await page.locator(`[data-module=hseAssets][data-id="${asset.id}"]`).click();
    const newest = page.locator('.hse-history [data-command=hse-inspection-toggle]').first();
    await newest.waitFor({ state: 'visible' });
    assert.equal(await newest.getAttribute('data-id'), inspection.id);
    await newest.click();
    const findings = findingsSection(page);
    await hasText(findings.locator('h4'), 'Rilievi');
    return findings;
  }

  const mobile = await session(env, { width: 360, height: 640 }, { mobile: true });
  const { page, reads } = mobile;
  try {
    const modal = page.locator('#modal');
    const form = modal.locator('#hse-finding-form');
    const findings = findingsSection(page);
    const cards = findings.locator('.hse-finding-card');
    const cardFor = id => cards.filter({ has: page.locator(`[data-command=hse-finding-history][data-id="${id}"]`) });
    const openForm = async () => {
      await findings.getByRole('button', { name: 'Nuovo rilievo' }).click();
      await form.waitFor({ state: 'visible' });
    };
    const submit = async target => {
      await target.locator('[type=submit]').click();
      await modal.waitFor({ state: 'hidden' });
    };
    const checkLayout = async () => {
      await noOverflow(page);
      const buttons = page.locator('.hse-finding-actions button:visible, #modal:visible button');
      const sizes = await buttons.evaluateAll(nodes => nodes.map(node => {
        const { width, height } = node.getBoundingClientRect();
        return { label: node.textContent.trim(), width, height };
      }));
      assert.ok(sizes.length, 'Expected visible finding actions');
      for (const { label, width, height } of sizes) {
        assert.ok(width >= 44 && height >= 44, `Finding action "${label}" measures ${width}×${height}px at 360px`);
      }
    };
    const transition = async (card, to, note = '') => {
      const action = card.locator(`[data-command=hse-finding-status][data-to="${to}"]`);
      await action.waitFor({ state: 'visible' });
      await checkLayout();
      await action.click();
      const statusForm = modal.locator('#hse-finding-status-form');
      await statusForm.locator('[name=note]').fill(note);
      await checkLayout();
      await submit(statusForm);
    };
    const switchRole = async role => {
      const [response] = await Promise.all([
        page.waitForResponse(response => new URL(response.url()).pathname === '/api/auth/logout'),
        page.locator('#logout').click(),
      ]);
      assert.equal(response.status(), 200);
      await page.locator('#login-form').waitFor();
      await signIn(page, role, site);
      await openLatestFindings(page);
    };
    const openHistory = async (card, id) => {
      await card.locator('[data-command=hse-finding-history]').click();
      const entries = modal.locator('.hse-finding-audit li');
      await entries.first().waitFor({ state: 'visible' });
      await checkLayout();
      const read = reads.find(({ pathname }) => pathname === `/api/hse/findings/${id}/history`);
      assert.ok(read, 'Expected a successful finding history request');
      assert.equal(read.body.finding.id, id);
      return { entries, events: read.body.history.map(({ action, changes }) => {
        const { status, note } = JSON.parse(changes);
        return [action, status, note ?? ''];
      }) };
    };

    const eventsBefore = await eventCount();
    const tasksBefore = await taskCount();
    await signIn(page, 'editor', site);
    await openLatestFindings(page);
    await hasText(findings.locator('p'), 'Nessun rilievo per questa ispezione.');
    await absent(cards);
    await checkLayout();
    await openForm();
    assert.equal(await form.locator('[name=itemCode]').inputValue(), preferred.item_code);
    await form.locator('[name=kind]').selectOption('observation');
    await form.locator('[name=description]').fill(observation);
    await form.locator('[name=addTask]').check();
    await form.locator('[name=executor]').fill('Synthetic executor');
    await form.locator('[name=verifier]').fill('Synthetic verifier');
    await form.locator('[name=dueDate]').fill('20/11/2026');
    await checkLayout();
    await submit(form);

    await hasText(cards.locator('.hse-finding-status'), 'Presa in carico');
    await hasText(cards.locator('.hse-finding-links dt'), 'Attività collegata');
    await hasText(cards.locator('.hse-finding-links dd'), observation);
    const [original, ...extra] = await findingsRows();
    assert.ok(original);
    assert.equal(extra.length, 0);
    assert.equal(original.item_code, preferred.item_code);
    assert.equal(original.kind, 'observation');
    assert.equal(original.revision, 1);
    assert.equal(original.status, 'actioned');
    assert.equal(original.hse_event_id, null);
    assert.equal(await eventCount(), eventsBefore);
    assert.equal(await taskCount(), tasksBefore + 1);
    const task = await db.get('SELECT title, kind, executor, verifier, due_date FROM tasks WHERE site_id = ? AND id = ?', site.id, original.task_id);
    assert.deepEqual({ ...task }, { title: observation, kind: 'corrective', executor: 'Synthetic executor',
      verifier: 'Synthetic verifier', due_date: '2026-11-20' });
    await go(page, 'tasks');
    await page.locator('[data-command=task-view][data-value=list]').click();
    await hasText(page.locator(`#task-results [data-command=detail][data-id="${original.task_id}"]`), observation);
    await openLatestFindings(page);

    const first = cardFor(original.id);
    await transition(first, 'corrected', correction);
    await hasText(first.locator('.hse-finding-status'), 'Corretto');
    await hasText(first.locator('.note'), 'Revisione 1');
    await switchRole('verifier');
    await transition(first, 'verified', verification);
    await hasText(first.locator('.hse-finding-status'), 'Verificato');
    await transition(first, 'closed');
    await hasText(first.locator('.hse-finding-status'), 'Chiuso');
    await switchRole('editor');
    await transition(first, 'reopened', recurrence);
    await hasText(first.locator('.hse-finding-status'), 'Riaperto');
    const [reopened, successor, ...duplicates] = await findingsRows();
    assert.ok(successor);
    assert.equal(duplicates.length, 0);
    assert.deepEqual([reopened.id, reopened.status, reopened.revision, reopened.superseded_by_id],
      [original.id, 'reopened', 1, successor.id]);
    assert.deepEqual([successor.revision, successor.supersedes_id, successor.task_id], [2, original.id, original.task_id]);
    const second = cardFor(successor.id);
    await hasText(second.locator('.note'), 'Revisione 2 · Sostituisce la revisione 1');

    // History belongs to each revision. The original has the correction and verification;
    // the successor's creation carries the recurrence note.
    const oldHistory = await openHistory(first, original.id);
    assert.deepEqual(oldHistory.events, [
      ['create', 'actioned', ''],
      ['update', { from: 'actioned', to: 'corrected' }, correction],
      ['update', { from: 'corrected', to: 'verified' }, verification],
      ['update', { from: 'verified', to: 'closed' }, ''],
      ['update', { from: 'closed', to: 'reopened' }, ''],
    ]);
    assert.equal(await oldHistory.entries.count(), 5);
    await hasText(oldHistory.entries.nth(1), correction);
    await hasText(oldHistory.entries.nth(2), verification);
    await closeModal(page);
    const newHistory = await openHistory(second, successor.id);
    assert.deepEqual(newHistory.events, [['create', 'actioned', recurrence]]);
    assert.equal(await newHistory.entries.count(), 1);
    await hasText(newHistory.entries, recurrence);
    await closeModal(page);

    const location = 'Synthetic lifting area';
    const measures = 'Synthetic work stopped and area secured';
    const [year, month, day] = DAY.slice(0, 10).split('-');
    await openForm();
    await form.locator('[name=kind]').selectOption('immediate_danger');
    await form.locator('[name=severity]').selectOption('high');
    await form.locator('[name=description]').fill(danger);
    await form.locator('[name=stopWorkDeclared]').check();
    await form.locator('[name=eventType]').selectOption('near_miss');
    await form.locator('[name=eventSeverity]').selectOption('high');
    await form.locator('[name=occurredOn]').fill(`${day}/${month}/${year}`);
    await form.locator('[name=location]').fill(location);
    await form.locator('[name=measures]').fill(measures);
    await checkLayout();
    await submit(form);

    const dangerCard = cards.filter({ hasText: danger });
    await hasText(dangerCard.locator('strong'), 'Fermo dei lavori dichiarato');
    await hasText(dangerCard.locator('.hse-finding-links dd'), 'Near miss');
    const rows = await findingsRows();
    assert.equal(rows.length, 3);
    const savedDanger = rows.find(row => row.description === danger);
    assert.ok(savedDanger?.hse_event_id);
    assert.equal(savedDanger.kind, 'immediate_danger');
    assert.equal(Boolean(savedDanger.stop_work_declared), true);
    assert.equal(await eventCount(), eventsBefore + 1);
    assert.equal(await taskCount(), tasksBefore + 1);
    const event = await db.get('SELECT type, severity, occurred_on, location, measures FROM hse_events WHERE site_id = ? AND id = ?',
      site.id, savedDanger.hse_event_id);
    assert.deepEqual({ ...event }, { type: 'near_miss', severity: 'high', occurred_on: DAY.slice(0, 10), location, measures });
    await checkLayout();
    await dangerCard.evaluate(card => card.scrollIntoView({ block: 'center' }));
    await page.screenshot({ path: '/tmp/siteassistant-c04d-findings-360.png' });

    await page.locator('[data-command=hse-view][data-value=register]').click();
    const eventRow = page.locator('#main tr').filter({ has: page.locator(`[data-command=hse-edit][data-id="${savedDanger.hse_event_id}"]`) });
    for (const value of ['Near miss', 'Alta', location, measures]) await hasText(eventRow, value);
    mobile.check();
  } finally { await mobile.context.close(); }

  const desktop = await session(env, { width: 1440, height: 900 });
  try {
    await signIn(desktop.page, 'editor', site);
    const findings = await openLatestFindings(desktop.page);
    const cards = findings.locator('.hse-finding-card');
    await hasText(cards.filter({ hasText: observation }).locator('.note'), 'Revisione 2 · Sostituisce la revisione 1');
    await hasText(cards.filter({ hasText: danger }).locator('strong'), 'Fermo dei lavori dichiarato');
    assert.equal(await cards.count(), 3);
    await noOverflow(desktop.page);
    await findings.evaluate(section => section.scrollIntoView({ block: 'center' }));
    await desktop.page.screenshot({ path: '/tmp/siteassistant-c04d-findings-1440.png' });
    desktop.check();
  } finally { await desktop.context.close(); }
  console.log('PASS C04d online: findings item default, corrective task refresh, editor/verifier lifecycle and revision audit, immediate danger and HSE register, 44px actions at 360×640, screenshots at 360×640 and 1440×900');
}

async function onlineReview(env) {
  const { db, site, asset } = env;
  const editor = await db.get('SELECT id FROM users WHERE email = ?', 'editor@example.invalid');
  const verifier = await db.get('SELECT id FROM users WHERE email = ?', 'verifier@example.invalid');
  const savedInspection = id => db.get('SELECT * FROM hse_inspections WHERE id = ?', id);
  const reviewNote = 'Browser review';
  const reopenNote = 'Browser recurrence';

  for (const viewport of [{ width: 360, height: 640 }, { width: 1440, height: 900 }]) {
    const { width } = viewport;
    const mobile = width === 360;
    const s = await session(env, viewport, { mobile });
    const { page } = s;
    const modal = page.locator('#modal');
    const rowFor = id => page.locator('.hse-history-row').filter({
      has: page.locator(`[data-command=hse-inspection-toggle][data-id="${id}"]`),
    });
    const badge = id => rowFor(id).locator('.hse-inspection-workflow');
    const openAsset = async () => {
      await go(page, 'hse');
      await page.locator('[data-command=hse-view][data-value=inspections]').click();
      await page.locator(`[data-module=hseAssets][data-id="${asset.id}"]`).click();
    };
    const openAs = async role => {
      await signIn(page, role, site);
      await openAsset();
    };
    const switchRole = async role => {
      const [response] = await Promise.all([
        page.waitForResponse(response => new URL(response.url()).pathname === '/api/auth/logout'),
        page.locator('#logout').click(),
      ]);
      assert.equal(response.status(), 200);
      await page.locator('#login-form').waitFor({ state: 'visible' });
      await openAs(role);
    };
    const checkLayout = async buttons => {
      await noOverflow(page);
      assert.ok(await modal.evaluate(dialog => !dialog.open || dialog.scrollWidth <= dialog.clientWidth + 1),
        `Inspection workflow dialog overflow at ${width}px`);
      if (!mobile) return;
      assert.equal(await page.evaluate(() => innerWidth), width);
      const sizes = await buttons.evaluateAll(nodes => nodes.map(node => {
        const { width, height } = node.getBoundingClientRect();
        return { label: node.textContent.trim(), width, height };
      }));
      assert.ok(sizes.length, 'Expected visible inspection workflow actions');
      for (const { label, width, height } of sizes) {
        assert.ok(width >= 44 && height >= 44, `Inspection action "${label}" measures ${width}×${height}px`);
      }
    };
    const saveForm = async form => {
      await form.locator('[type=submit]').click();
      await modal.waitFor({ state: 'hidden' });
    };
    const create = async purpose => {
      const marker = `Synthetic C05c ${purpose} ${width}`;
      await page.locator('[data-command=hse-inspection-new]').click();
      const form = modal.locator('#hse-inspection-form');
      await form.locator('[name=performedBy]').fill(marker);
      const checks = form.locator('[data-inspection-row]');
      const count = await checks.count();
      assert.ok(count, 'Expected the C03b checklist fixture');
      const next = form.locator('[data-step="1"]');
      for (let index = 0; index < count; index++) {
        await next.click();
        await checks.nth(index).locator('[data-result=ok]').click();
      }
      await next.click();
      await form.locator('[name=outcome]').selectOption('pass');
      await saveForm(form);
      const rows = await db.all('SELECT id, status, revision, submitted_by_id FROM hse_inspections WHERE asset_id = ? AND performed_by = ?',
        asset.id, marker);
      assert.equal(rows.length, 1);
      const [inspection] = rows;
      assert.deepEqual([inspection.status, inspection.revision, inspection.submitted_by_id], ['submitted', 1, editor.id]);
      await hasText(badge(inspection.id), 'Inviata');
      await hasText(rowFor(inspection.id).locator(':scope > p.note'), 'Revisione 1');
      await rowFor(inspection.id).locator('.hse-inspection-items').waitFor({ state: 'visible' });
      return inspection.id;
    };
    const transition = async (id, to, note, rejection) => {
      const action = rowFor(id).locator(`[data-command=hse-inspection-status][data-to="${to}"]`);
      await action.waitFor({ state: 'visible' });
      await checkLayout(rowFor(id).locator('.hse-inspection-actions button:visible'));
      await action.click();
      const form = modal.locator(`#hse-inspection-status-form[data-id="${id}"][data-to="${to}"]`);
      const noteField = form.locator('[name=note]');
      await noteField.waitFor({ state: 'visible' });
      assert.equal(await noteField.evaluate(field => field.required), to !== 'closed');
      await noteField.fill(note);
      await checkLayout(modal.locator('button:visible'));
      const [response] = await Promise.all([
        page.waitForResponse(response => new URL(response.url()).pathname === `/api/hse/inspections/${id}/status` &&
          response.request().method() === 'PATCH'),
        form.locator('[type=submit]').click(),
      ]);
      if (rejection) {
        assert.equal(response.status(), 409);
        assert.equal((await response.json()).code, rejection.code);
        await hasText(form.locator('[role=alert]'), rejection.message);
        await closeModal(page);
      } else {
        assert.equal(response.status(), 200);
        await modal.waitFor({ state: 'hidden' });
      }
    };
    const openAudit = async id => {
      await rowFor(id).locator('[data-command=hse-inspection-history]').click();
      const entries = modal.locator('.hse-inspection-audit li.event');
      await entries.first().waitFor({ state: 'visible' });
      await hasText(modal.locator('#modal-title'), 'Cronologia dell’ispezione');
      await checkLayout(modal.locator('button:visible'));
      return entries;
    };

    try {
      await openAs('editor');
      const clean = await create('clean');
      await absent(rowFor(clean).locator('[data-command=hse-inspection-status][data-to=reviewed]'));
      const blocked = await create('with open finding');
      const findings = rowFor(blocked).locator('.hse-findings');
      const findingDescription = 'Synthetic C05c unresolved observation';
      await findings.locator('[data-command=hse-finding-new]').click();
      const findingForm = modal.locator('#hse-finding-form');
      await findingForm.locator('[name=kind]').selectOption('observation');
      await findingForm.locator('[name=severity]').selectOption('low');
      await findingForm.locator('[name=description]').fill(findingDescription);
      await saveForm(findingForm);
      const finding = findings.locator('.hse-finding-card').filter({ hasText: findingDescription });
      await hasText(finding.locator('.hse-finding-status'), 'Aperto');
      assert.equal((await db.get('SELECT status FROM inspection_findings WHERE inspection_id = ? AND description = ?',
        blocked, findingDescription)).status, 'open');

      await switchRole('verifier');
      for (const id of [clean, blocked]) {
        await transition(id, 'reviewed', reviewNote);
        await hasText(badge(id), 'Verificata');
        const reviewed = await savedInspection(id);
        assert.equal(reviewed.status, 'reviewed');
        assert.equal(reviewed.reviewed_by_id, verifier.id);
        assert.ok(reviewed.reviewed_at);
      }
      await transition(blocked, 'closed', '', {
        code: 'FINDINGS_OPEN', message: 'Risolvi i rilievi aperti prima di chiudere l’ispezione.',
      });
      await hasText(badge(blocked), 'Verificata');
      const stillReviewed = await savedInspection(blocked);
      assert.deepEqual([stillReviewed.status, stillReviewed.closed_at], ['reviewed', null]);
      const unresolved = await db.all(`SELECT id FROM inspection_findings WHERE inspection_id = ?
        AND status IN ('open', 'actioned', 'corrected')`, clean);
      assert.deepEqual(unresolved, []);
      await transition(clean, 'closed', '');
      await hasText(badge(clean), 'Chiusa');
      const closed = await savedInspection(clean);
      assert.equal(closed.status, 'closed');
      assert.ok(closed.closed_at);

      await switchRole('editor');
      await transition(clean, 'reopened', reopenNote);
      await hasText(badge(clean), 'Riaperta');
      await hasText(rowFor(clean).locator(':scope > p.note'), 'Revisione 1');
      const previous = await savedInspection(clean);
      const successors = await db.all('SELECT id, status, revision, submitted_by_id FROM hse_inspections WHERE supersedes_id = ?', clean);
      assert.equal(successors.length, 1);
      const [successor] = successors;
      assert.deepEqual([previous.status, previous.revision, previous.superseded_by_id], ['reopened', 1, successor.id]);
      assert.deepEqual([successor.status, successor.revision, successor.submitted_by_id], ['submitted', 2, editor.id]);
      await hasText(badge(successor.id), 'Inviata');
      await hasText(rowFor(successor.id).locator(':scope > p.note'), 'Revisione 2 · Sostituisce la revisione 1');

      // Inspection audit entries are scoped to a revision.
      const previousAudit = await openAudit(clean);
      assert.deepEqual(await previousAudit.locator('strong').allTextContents(),
        ['Creata · Inviata', 'Inviata → Verificata', 'Verificata → Chiusa', 'Chiusa → Riaperta']);
      const reviewEvent = previousAudit.filter({ hasText: 'Inviata → Verificata' });
      await hasText(reviewEvent.locator('p'), reviewNote);
      assert.equal(await reviewEvent.locator('time').getAttribute('datetime'), closed.reviewed_at);
      await closeModal(page);
      const successorAudit = await openAudit(successor.id);
      assert.deepEqual(await successorAudit.locator('strong').allTextContents(), ['Creata · Inviata']);
      await hasText(successorAudit.locator('p'), reopenNote);
      await closeModal(page);

      await checkLayout(rowFor(successor.id).locator('.hse-inspection-actions button:visible'));
      await rowFor(successor.id).evaluate(row => row.scrollIntoView({ block: 'center' }));
      await page.screenshot({ path: `/tmp/siteassistant-c05c-review-${width}.png` });
      s.check();
    } finally { await s.context.close(); }
  }
  console.log('PASS C05c online: editor submission and review action hidden, verifier review and close, open finding blocks close, editor reopen and revision audit, 44px actions at 360×640, screenshots at 360×640 and 1440×900');
}

async function pending(page) {
  return page.evaluate(async () => {
    const { listOps } = await import('/offline.mjs');
    return (await listOps()).length;
  });
}
async function until(read, predicate, message) {
  const end = Date.now() + 15000;
  do {
    const value = await read();
    if (predicate(value)) return value;
    await new Promise(resolve => setTimeout(resolve, 50));
  } while (Date.now() < end);
  assert.fail(message);
}
async function offline(env) {
  const s = await session(env, { width: 390, height: 844 });
  const { page } = s;
  const date = '2026-11-17', marker = `C03 offline replay ${randomUUID()}`;
  const plan = `${marker} plan`, actual = `${marker} actual`;
  const rows = () => env.db.all('SELECT * FROM diary WHERE site_id = ? AND operational_date = ? AND shift = ?', env.site.id, date, 'night');
  try {
    await signIn(page, 'editor', env.site);
    await hasText(page.locator('.today-content'), IMPEDIMENT);
    await openTask(page, env); await openWbs(page, env, true); await openProgress(page, env);
    await go(page, 'diary'); await setDiaryDate(page, date);
    assert.equal((await rows()).length, 0, 'Offline diary slot must start empty');
    assert.equal(await pending(page), 0);
    await s.setOffline(true);
    await page.waitForFunction(() => !navigator.onLine);
    await hasText(page.locator('#offline-banner'), 'Offline');
    await page.locator('[data-command=new-entry]').first().click();
    await page.selectOption('#entry-form [name=shift]', 'night');
    await page.locator('#entry-form [name=plan]').fill(plan);
    await page.locator('#entry-form [name=actual]').fill(actual);
    await page.locator('#entry-form [type=submit]').click();
    await page.locator('#modal').waitFor({ state: 'hidden' });
    const local = page.locator('.diary-entry').filter({ hasText: plan });
    await hasText(local, actual); await hasText(local, 'Turno notturno');
    await hasText(local.locator('.sync-pending'), 'in attesa di sync');
    await hasText(page.locator('#offline-banner'), '1 in attesa di sync');
    assert.equal(await pending(page), 1);
    assert.equal((await rows()).length, 0, 'Offline write reached SQLite');
    await s.setOffline(false); // The real online event invokes the app's syncQueue.
    await page.waitForFunction(() => navigator.onLine);
    const saved = await until(rows, value => value.length > 0, 'Diary did not replay to SQLite');
    assert.equal(saved.length, 1); assert.equal(saved[0].plan, plan); assert.equal(saved[0].actual, actual);
    await until(() => pending(page), value => value === 0, 'Pending queue did not drain');
    await hasText(page.locator('.diary-entry').filter({ hasText: plan }), actual);
    await page.locator('.diary-entry').filter({ hasText: plan }).locator('[class*=sync-]').waitFor({ state: 'hidden' });
    await page.locator('#offline-banner [data-command=sync-now]').waitFor({ state: 'hidden' });
    // Trigger a second natural sync and wait for its UI load to finish; no duplicate.
    await s.setOffline(true); await page.waitForFunction(() => !navigator.onLine);
    const diaryReads = s.reads.filter(read => read.pathname === '/api/diary').length;
    await s.setOffline(false);
    await until(() => s.reads.filter(read => read.pathname === '/api/diary').length,
      count => count > diaryReads, 'Second online event did not refresh diary');
    await page.waitForFunction(() => navigator.onLine && !document.querySelector('#site-select').disabled);
    await until(() => pending(page), value => value === 0, 'Queue returned after second sync');
    assert.equal((await rows()).length, 1, 'Replay duplicated the diary slot');
    await page.reload();
    await page.waitForFunction(() => document.querySelector('#site-select')?.options.length > 0 && !document.querySelector('#site-select').disabled);
    assert.equal(await page.locator('#site-select').inputValue(), env.site.id);
    await go(page, 'diary'); await setDiaryDate(page, date);
    await hasText(page.locator('.diary-entry').filter({ hasText: plan }), actual);
    assert.equal((await rows()).length, 1);
    assert.equal(await pending(page), 0);
    await s.setOffline(true);
    const scope = await page.evaluate(async () => {
      const { getMirror, enqueue } = await import('/offline.mjs');
      const { scope } = await getMirror('active');
      await enqueue({ scope, op_type: 'create_task', payload: { title: 'Discarded at sign-out' } });
      return scope;
    });
    await page.locator('#logout').click();
    await page.locator('#login-form').waitFor();
    assert.deepEqual(await page.evaluate(async scope => {
      const { getMirror, listOps } = await import('/offline.mjs');
      return [(await getMirror(`state:${scope}`)) ?? null, (await getMirror('active')) ?? null, (await listOps(scope)).length];
    }, scope), [null, null, 0]);
    const revocation = page.waitForResponse(response => new URL(response.url()).pathname === '/api/auth/logout');
    await s.setOffline(false);
    assert.equal((await revocation).status(), 200);
    await page.reload();
    await page.locator('#login-form').waitFor();
    assert.equal((await env.db.get("SELECT count(*) AS count FROM tasks WHERE title = 'Discarded at sign-out'")).count, 0);
    s.check();
    console.log('PASS offline: C03 diary replays once, sign-out purges IndexedDB and reconnect revokes the session');
  } finally { await s.context.close(); }
}

// --- C-11: visual evidence of the areas view -------------------------------
// This case is evidence, not a regression: it renders the field view of the
// handover areas at the two supported viewports and writes the two PNGs the
// C-11 card still lists as pending. It reuses the same impianto as the online
// case — in-memory SQLite, loopback server, intercepted shell — so it needs no
// server started by hand and no environment beyond the one the other browser
// flows already need (Playwright and Chromium, see README). C11_EVIDENCE_DIR
// overrides the output folder; the default is the evidence path the card names.
// The demo fixture records no handover dossier, so this case creates synthetic
// dossiers and release decisions through the loopback HTTP API, with a
// password-confirmed owner session: the areas view is then exercised end to end,
// not rendered from a stub. Screenshots are written outside the checkout, in the
// evidence folder the card names, and cover the whole rendered page so no area
// card is cut at the fold.
const AREAS_EVIDENCE_DIR = process.env.C11_EVIDENCE_DIR || '/root/vps-ops/evidence/c11';
const AREAS_MOBILE_SHOT = path.join(AREAS_EVIDENCE_DIR, 'areas-mobile-390.png');
const AREAS_DESKTOP_SHOT = path.join(AREAS_EVIDENCE_DIR, 'areas-desktop-1440.png');
const AREAS_PASSWORD = 'Local-owner-5b!';
const AREAS_CONDITIONS = 'Synthetic supervision by the area manager.';
const AREAS_MEASURES = 'Synthetic daily check of the residual punch list.';

async function apiCall(url, { method = 'GET', body, cookie } = {}) {
  const response = await fetch(url, { method,
    headers: { ...(cookie ? { cookie } : {}), ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await response.text();
  assert.ok(response.status >= 200 && response.status < 300, `${method} ${url} answered ${response.status}: ${text}`);
  return text ? JSON.parse(text) : null;
}

// Synthetic fixture: one dossier releases a room with restrictions, a second
// room of the same dossier stays outside the recorded perimeter, and a second
// dossier releases a room for its declared use. That gives the view three areas
// in three different effective states without inventing a state: each one is
// the C-09 effective state the server recomputes at the read.
async function areasFixture(env) {
  const { login, createLoginLimiter } = await import('../server/auth.mjs');
  const { token } = await login(env.db, { email: 'owner@example.invalid', password: AREAS_PASSWORD },
    { limiter: createLoginLimiter() });
  const cookie = `sa_session=${token}`;
  const base = `${env.apiUrl}/api/sites/${env.site.id}`;
  const post = (route, body) => apiCall(`${base}/${route}`, { method: 'POST', body, cookie });
  const owner = await env.db.get('SELECT id, name FROM users WHERE email = ?', 'owner@example.invalid');
  const place = name => apiCall(`${env.apiUrl}/api/places`, { method: 'POST', cookie,
    body: { siteId: env.site.id, kind: 'room', name } });
  const released = await place('Synthetic released room');
  const outside = await place('Synthetic room outside the perimeter');
  const definedUse = await place('Synthetic defined-use room');
  const person = await post('people', { reason: 'Synthetic areas fixture', name: 'Synthetic areas authority' });
  await post('account-links', { reason: 'Synthetic areas fixture', personId: person.id, accountId: owner.id });
  const grant = await post('authority-roles', { reason: 'Synthetic areas fixture', personId: person.id,
    role: 'verifier', validFrom: '2026-01-01T00:00:00.000Z', validTo: '2031-12-31T00:00:00.000Z' });
  const prepare = async (title, placeIds) => {
    const dossier = await post('handover/dossiers', { title });
    const revision = await post(`handover/dossiers/${dossier.id}/revisions`,
      { title: 'Synthetic issue', intendedUse: 'Synthetic delivery documentation', excludedPlaceIds: [] });
    for (const placeId of placeIds) {
      await post(`handover/dossiers/${dossier.id}/revisions/${revision.id}/refs`, { refKind: 'place', refId: placeId });
    }
    const published = await post(`handover/dossiers/${dossier.id}/revisions/${revision.id}/publish`);
    // An attestation requires a password confirmation inside the five-minute
    // window the server enforces, exactly as a real release decision does.
    await apiCall(`${env.apiUrl}/api/auth/reauthenticate`, { method: 'POST', cookie,
      body: { password: AREAS_PASSWORD } });
    await post(`handover/dossiers/${dossier.id}/revisions/${revision.id}/attestations`,
      { authorityRoleId: grant.id, text: 'Synthetic delivery confirmed.', revisionContentHash: published.content_hash });
    return { dossier, revision: published };
  };
  const release = (dossier, body) => post(`handover/dossiers/${dossier.id}/releases`, body);
  const restricted = await prepare('Synthetic restricted dossier', [released.id, outside.id]);
  await release(restricted.dossier, {
    outcome: 'released_with_restrictions', revisionId: restricted.revision.id,
    conditions: AREAS_CONDITIONS, measures: AREAS_MEASURES,
    scope: [{ kind: 'place', id: released.id }], users: [{ role: 'verifier' }],
    validity: { until: '2030-12-31' },
    residualActions: [{ action: 'Synthetic residual action', responsibleUserId: owner.id }],
  });
  const defined = await prepare('Synthetic defined-use dossier', [definedUse.id]);
  await release(defined.dossier, { outcome: 'released_for_defined_use', revisionId: defined.revision.id });
  return { released, outside, definedUse };
}

// The PNG header carries the real capture size.
function pngSize(buffer) {
  assert.equal(buffer.subarray(1, 4).toString('ascii'), 'PNG', 'Evidence file is not a PNG');
  return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
}

// A Playwright full-page capture paints a fixed bar at the bottom of the
// viewport, in the middle of the image: on the phone the bottom navigation
// would sit over the state counts and cut them. Growing the viewport to the
// rendered height instead keeps the page in its normal flow — the fixed bar
// stays at the foot of the capture — and leaves the width untouched.
async function captureWholePage(page, file) {
  const width = page.viewportSize().width;
  const measure = () => page.evaluate(() => Math.ceil(document.documentElement.scrollHeight));
  let height = await measure();
  await page.setViewportSize({ width, height });
  const grown = await measure();
  if (grown > height) {
    height = grown;
    await page.setViewportSize({ width, height });
  }
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await noOverflow(page);
  await page.screenshot({ path: file });
  return { width, height };
}

async function areasShots(env) {
  const { messages } = await import('../app/i18n.mjs');
  const viewSource = await fs.readFile(path.join(appRoot, 'areas-ui.mjs'), 'utf8');
  // The view names, in code and on screen, that a release it cannot verify is
  // not a release. The wording is part of the evidence, not decoration.
  assert.match(viewSource, /unverifiable:\s*'areaReasonUnverifiable'/);
  assert.match(messages.it.areaReasonUnverifiable, /non può stabilire/);
  assert.match(messages.en.areaReasonUnverifiable, /cannot state/);
  assert.match(messages.it.areasServerNotice, /non è verificabile/);
  assert.match(messages.en.areasServerNotice, /cannot be verified/);
  await areasFixture(env);
  await fs.mkdir(AREAS_EVIDENCE_DIR, { recursive: true });
  const shots = [];
  for (const shot of [
    { viewport: { width: 390, height: 844 }, mobile: true, file: AREAS_MOBILE_SHOT },
    { viewport: { width: 1440, height: 900 }, mobile: false, file: AREAS_DESKTOP_SHOT },
  ]) {
    const s = await session(env, shot.viewport, { mobile: shot.mobile });
    try {
      const { page } = s;
      await signIn(page, 'owner', env.site);
      await go(page, 'areas');
      const view = page.locator('[data-handover-areas]');
      await view.waitFor({ state: 'visible' });
      assert.equal(await view.getAttribute('data-areas-state'), 'ready', 'The areas view is not showing a server state');
      const lang = await page.evaluate(() => document.documentElement.lang?.startsWith('en') ? 'en' : 'it');
      // The server notice states that the effective state cannot be verified
      // without a connection: the view never falls back to a stored state.
      await hasText(page.locator('[data-area-server-notice]'), messages[lang].areasServerNotice);
      const cards = page.locator('.area-card');
      const states = await cards.evaluateAll(rows => rows.map(row => row.dataset.areaState));
      assert.equal(states.length, 3, `Unexpected area cards: ${states.join(', ')}`);
      assert.ok(new Set(states).size >= 2, `The areas do not show different states: ${states.join(', ')}`);
      for (const [state, key] of [['released_with_restrictions', 'areaStateRestricted'],
        ['not_released', 'areaStateNotReleased'], ['released_for_defined_use', 'areaStateDefinedUse']]) {
        assert.ok(states.includes(state), `Missing the ${state} area: ${states.join(', ')}`);
        const text = await cards.filter({ has: page.locator(`[data-area-state="${state}"]`) }).first().textContent();
        assert.ok(text.includes(messages[lang][key]),
          `Area ${state} does not name its state: ${text.slice(0, 200)}`);
      }
      // The recorded restrictions are visible to the role that decided them.
      await hasText(page.locator('[data-area-restrictions]'), AREAS_CONDITIONS);
      const overflowing = await page.evaluate(() => [...document.querySelectorAll('.area-card')].flatMap(card => {
        const box = card.getBoundingClientRect();
        return [...card.querySelectorAll('dd, code')].filter(node => {
          const rect = node.getBoundingClientRect();
          return rect.width > 0 && rect.right > box.right + 0.5;
        }).map(node => `${node.tagName}:${Math.round(node.getBoundingClientRect().right - box.right)}px:${node.textContent.slice(0, 40)}`);
      }));
      if (overflowing.length) console.log(`WARN areas layout at ${shot.viewport.width}px: content past card edge`, overflowing);
      await noOverflow(page);
      const capture = await captureWholePage(page, shot.file);
      const png = await fs.readFile(shot.file);
      const size = pngSize(png);
      assert.ok(png.length > 0, 'The screenshot is empty');
      assert.equal(size.width, capture.width, `The capture is not ${capture.width}px wide`);
      s.check();
      shots.push({ ...shot, bytes: png.length, ...size });
    } finally { await s.context.close(); }
  }
  for (const shot of shots) {
    console.log(`C-11 areas evidence: ${shot.file} — ${shot.width}x${shot.height}px, ${shot.bytes} bytes ` +
      `(viewport ${shot.viewport.width}x${shot.viewport.height}${shot.mobile ? ', mobile' : ', desktop'})`);
  }
  console.log('PASS areas-shots: effective state for three areas in different states, restrictions, ' +
    'unverifiable notice, no horizontal overflow');
}

async function run() {
  const args = process.argv.slice(2);
  assert.ok(args.length <= 1 && (!args[0] || ['--case=online', '--case=offline', '--case=areas-shots'].includes(args[0])),
    'Usage: node tests/browser-c03.cjs [--case=online|--case=offline|--case=areas-shots]');
  const selected = args[0]?.slice('--case='.length) || 'online';
  const env = await setup();
  try { await ({ online, offline, 'areas-shots': areasShots })[selected](env); }
  finally {
    await env.browser.close();
    await new Promise(resolve => env.server.close(resolve));
    await env.db.close();
  }
}
run().catch(error => { console.error(error); process.exitCode = 1; });
