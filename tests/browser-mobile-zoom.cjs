const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { once } = require('node:events');
const { join } = require('node:path');
const { chromium } = require('playwright');

// F-21: the same-origin guard for cookie-authenticated auth writes requires an
// HTTPS public origin, so the loopback HTTP API is proxied behind the synthetic
// HTTPS origin below (same pattern as tests/browser-assets.cjs). Without
// publicUrl every browser login is refused with 403 FORBIDDEN.
const ORIGIN = 'https://app.example.invalid';
const APP_ROOT = join(__dirname, '../app');

async function attachRouting(context, apiUrl) {
  await context.route('**/*', async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.pathname.startsWith('/api/')) {
      const response = await route.fetch({
        url: `${apiUrl}${url.pathname}${url.search}`,
        headers: { ...request.headers(), origin: ORIGIN },
        maxRedirects: 0,
      });
      return route.fulfill({ response });
    }
    if (url.origin !== ORIGIN) return route.abort('blockedbyclient');
    const file = url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname.slice(1));
    if (file.includes('..')) return route.abort('blockedbyclient');
    const contentType = {
      '.html': 'text/html', '.css': 'text/css', '.mjs': 'text/javascript', '.js': 'text/javascript',
      '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml', '.woff2': 'font/woff2',
      '.json': 'application/json',
    }[path.extname(file)];
    if (!contentType) return route.abort('blockedbyclient');
    try {
      return route.fulfill({ contentType, body: await fs.readFile(path.join(APP_ROOT, file)) });
    } catch {
      return route.abort('blockedbyclient');
    }
  });
}

async function signIn(page) {
  const login = page.locator('#login-form');
  await login.waitFor();
  await login.locator('[name=email]').fill('owner@example.invalid');
  await login.locator('[name=password]').fill('Local-owner-5b!');
  await login.locator('[type=submit]').tap();
  await login.waitFor({ state: 'detached' });
}

async function checkNoPageOverflow(page) {
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
}

async function checkFieldSize(container) {
  const sizes = await container.locator('input:visible, select:visible, textarea:visible').evaluateAll(
    fields => fields.map(field => parseFloat(getComputedStyle(field).fontSize)).filter(Number.isFinite),
  );
  assert.ok(sizes.length > 0);
  assert.ok(sizes.every(size => size >= 16), `Mobile field sizes: ${sizes.join(', ')}`);
}

async function checkMobile(browser, apiUrl, width) {
  const viewport = { width, height: 812 };
  const context = await browser.newContext({ viewport, isMobile: true, hasTouch: true, deviceScaleFactor: 2, serviceWorkers: 'block' });
  await attachRouting(context, apiUrl);
  try {
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(ORIGIN);
    await signIn(page);
    const navigation = page.locator('#navigation');
    const tasks = navigation.locator('a[href="#tasks"]');
    await tasks.waitFor();
    await checkNoPageOverflow(page);
    await navigation.locator('[data-command=more-nav]').tap();
    const dialog = page.locator('#modal');
    await dialog.locator('.more-nav a[href="#sites"]').waitFor();
    await dialog.locator('.modal-header [data-command=close-modal]').tap();
    await tasks.tap();
    await page.locator('#task-results').waitFor();
    await page.locator('[data-command=task-view][data-value=list]').tap();
    const table = page.locator('#task-results .table-scroll');
    await table.locator('tbody tr').first().waitFor();
    await checkNoPageOverflow(page);
    const tableScroll = await table.evaluate(element => {
      const left = element.scrollLeft;
      element.scrollLeft = element.scrollWidth;
      const result = {
        scrollWidth: element.scrollWidth, clientWidth: element.clientWidth,
        overflowX: getComputedStyle(element).overflowX, before: left, after: element.scrollLeft,
      };
      element.scrollLeft = left;
      return result;
    });
    // At phone widths (<=800px) tables become cards by design
    // (app/styles.css: .core-table-wrap overflow visible, rows block):
    // either the wrapper actually scrolls, or no horizontal overflow exists.
    if (tableScroll.scrollWidth > tableScroll.clientWidth) {
      assert.ok(tableScroll.after > tableScroll.before,
        `task table does not scroll horizontally at ${width}px: ${JSON.stringify(tableScroll)}`);
    } else {
      assert.ok(tableScroll.scrollWidth <= tableScroll.clientWidth + 1,
        `task table overflows in cards mode at ${width}px: ${JSON.stringify(tableScroll)}`);
      console.log(`TABLE ${width}px cards mode (no h-scroll by design): ${JSON.stringify(tableScroll)}`);
    }
    await checkFieldSize(page.locator('.notebook-tools'));
    await checkFieldSize(page.locator('.site-control'));

    const cdp = await context.newCDPSession(page);
    // Chromium desktop cannot synthesize a reliable pinch through CDP. Verify
    // the page accepts a changed visual scale and keep real pinch testing for
    // the Safari/iOS pass.
    await cdp.send('Emulation.setPageScaleFactor', { pageScaleFactor: 1.7 });
    await page.waitForFunction(() => visualViewport.scale > 1.2);
    await cdp.send('Emulation.setPageScaleFactor', { pageScaleFactor: 1 });

    await page.locator('[data-command=new-task]').tap();
    const form = page.locator('#task-form');
    await form.waitFor();
    await checkFieldSize(form);
    // Chromium headless has no system keyboard. Reduce the viewport to exercise
    // focusing, scrolling and submitting with similar vertical space.
    await page.setViewportSize({ width, height: 330 });
    const title = form.locator('[name=title]');
    await title.focus();
    await page.keyboard.type(`Synthetic mobile task ${width}`);
    assert.equal(await title.inputValue(), `Synthetic mobile task ${width}`);
    assert.equal(await page.evaluate(() => visualViewport.scale), 1);
    await checkNoPageOverflow(page);
    const cancel = form.locator('[data-command=close-modal]');
    await cancel.scrollIntoViewIfNeeded();
    assert.ok((await cancel.boundingBox()).y >= 0);
    await cancel.tap();
    await dialog.waitFor({ state: 'hidden' });
    await page.setViewportSize(viewport);
    assert.deepEqual(errors, []);
    console.log(`PASS mobile Chromium ${width}px: navigation, table scroll, page scale and form at reduced height`);
  } finally {
    await context.close();
  }
}

// --- F-21: long dialogs on emulated phones (390x844 and 320x568) ---
// Emulation limits: no iOS keyboard, no real pinch (see the CDP note above);
// backdrop taps and Escape are synthesized touches/keys.

async function dialogMetrics(page, dialogSel, submitSel, cancelSel) {
  const initial = await page.evaluate(({ dialogSel }) => {
    const dialog = document.querySelector(dialogSel);
    if (!dialog) return null;
    const fields = [...dialog.querySelectorAll('input, select, textarea')]
      .filter(field => field.getBoundingClientRect().width > 0)
      .map(field => parseFloat(getComputedStyle(field).fontSize));
    return {
      open: dialog.open,
      scrollWidth: dialog.scrollWidth,
      clientWidth: dialog.clientWidth,
      scrollHeight: dialog.scrollHeight,
      clientHeight: dialog.clientHeight,
      fieldsMinFont: fields.length ? Math.min(...fields) : null,
      fieldsCount: fields.length,
    };
  }, { dialogSel });
  assert.ok(initial?.open, `${dialogSel} is not open`);
  await page.evaluate(({ dialogSel }) => {
    const dialog = document.querySelector(dialogSel);
    for (const element of [dialog, ...dialog.querySelectorAll('*')]) {
      if (element.scrollHeight > element.clientHeight + 1) element.scrollTop = element.scrollHeight;
    }
  }, { dialogSel });
  await page.waitForTimeout(150);
  const after = await page.evaluate(({ dialogSel, submitSel, cancelSel }) => {
    const dialog = document.querySelector(dialogSel);
    const header = dialog.querySelector('.modal-header');
    const headerRect = header?.getBoundingClientRect();
    const box = (selector) => {
      const element = selector && dialog.querySelector(selector);
      if (!element) return null;
      const rect = element.getBoundingClientRect();
      return { y: Math.round(rect.y), bottom: Math.round(rect.bottom), visibleInViewport: rect.y >= -1 && rect.bottom <= innerHeight + 1 && rect.width > 0 };
    };
    return {
      headerVisibleAfterScroll: Boolean(headerRect && headerRect.y >= -1 && headerRect.bottom <= innerHeight + 1),
      headerPosition: header ? getComputedStyle(header).position : null,
      submit: box(submitSel),
      cancel: box(cancelSel),
    };
  }, { dialogSel, submitSel, cancelSel });
  return { ...initial, ...after };
}

async function tapBackdrop(page, dialogSel) {
  const point = await page.evaluate(({ dialogSel }) => {
    const dialog = document.querySelector(dialogSel);
    if (!dialog) return null;
    const rect = dialog.getBoundingClientRect();
    if (rect.x <= 4 && rect.y <= 4) return { outside: false };
    return { outside: true, x: Math.max(2, rect.x - 8), y: Math.max(2, rect.y - 8) };
  }, { dialogSel });
  if (!point?.outside) return { outside: false, stillOpen: null };
  await page.touchscreen.tap(point.x, point.y);
  await page.waitForTimeout(250);
  return {
    outside: true,
    stillOpen: await page.evaluate(({ dialogSel }) => Boolean(document.querySelector(dialogSel)?.open), { dialogSel }),
  };
}

async function pressEscape(page, dialogSel) {
  await page.keyboard.press('Escape');
  await page.waitForTimeout(250);
  return page.evaluate(({ dialogSel }) => Boolean(document.querySelector(dialogSel)?.open), { dialogSel });
}

function evidence(viewport, label, data) {
  console.log(`EVIDENCE ${viewport.width}x${viewport.height} ${label} ${JSON.stringify(data)}`);
}

async function checkLongDialogs(browser, apiUrl, viewport) {
  const context = await browser.newContext({ viewport, isMobile: true, hasTouch: true, deviceScaleFactor: 2, serviceWorkers: 'block' });
  await attachRouting(context, apiUrl);
  try {
    const page = await context.newPage();
    page.setDefaultTimeout(15000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(ORIGIN);
    await signIn(page);
    const label = `${viewport.width}x${viewport.height}`;

    // Generic #modal: the new-task form. There is no separate task edit form
    // in the client (showTaskForm is the only task form), so new covers
    // #task-form; see docs/mobile-dialog-evidence.md.
    await page.evaluate(() => { location.hash = '#tasks'; });
    await page.locator('[data-command=new-task]').waitFor({ state: 'attached' });
    await page.locator('[data-command=new-task]').tap();
    await page.locator('#task-form').waitFor();
    let metrics = await dialogMetrics(page, '#modal', '#task-form [type=submit]', '#task-form [data-command=close-modal]');
    evidence(viewport, 'task-form-new', metrics);
    assert.ok(metrics.scrollWidth <= metrics.clientWidth + 1, `task dialog h-overflow ${metrics.scrollWidth}/${metrics.clientWidth}`);
    assert.ok(metrics.fieldsCount > 0 && metrics.fieldsMinFont >= 16, `task field fonts ${metrics.fieldsMinFont}`);
    assert.ok(metrics.submit.visibleInViewport && metrics.cancel.visibleInViewport, 'task actions unreachable after scroll to bottom');
    await page.locator('#task-form [name=title]').fill('Dirty synthetic title F21');
    const taskEscDirtyOpen = await pressEscape(page, '#modal');
    const taskBackdrop = await tapBackdrop(page, '#modal');
    evidence(viewport, 'task-form-new-close', { escDirtyStillOpen: taskEscDirtyOpen, backdrop: taskBackdrop });
    assert.ok(taskEscDirtyOpen, 'Escape with dirty data must not close the task form');
    assert.ok(!taskBackdrop.outside || taskBackdrop.stillOpen, 'backdrop tap must not close the task form');
    await page.locator('#task-form [data-command=close-modal]').tap();
    await page.locator('#modal').waitFor({ state: 'hidden' });
    // Pristine Escape closes cleanly.
    await page.locator('[data-command=new-task]').tap();
    await page.locator('#task-form').waitFor();
    assert.equal(await pressEscape(page, '#modal'), false, 'Escape on a pristine task form should close it');

    // HSE inspection: full-viewport modal, header and footer outside the
    // internal scroll area (.hse-form-scroll). The hse module is excluded by
    // default (server/module-access.mjs); as in tests/browser-hse.cjs the
    // exclusion is lifted in this process only to reach the dialog.
    await page.evaluate(() => { location.hash = '#hse'; });
    await page.locator('[data-command=hse-view][data-value=inspections]').tap();
    const assetName = `Synthetic lifting station F21 ${label}`;
    await page.locator('[data-command=hse-asset-new]').first().tap();
    await page.locator('#hse-asset-form [name=name]').fill(assetName);
    await page.locator('#hse-asset-form [name=templateCode]').selectOption('it_lifting');
    await page.locator('#hse-asset-form [type=submit]').tap();
    await page.locator('#modal').waitFor({ state: 'hidden' });
    await page.locator('[data-module=hseAssets]').filter({ hasText: assetName }).first().tap();
    await page.locator('[data-command=hse-inspection-new]').first().tap();
    await page.locator('#modal.hse-inspection-modal').waitFor();
    metrics = await dialogMetrics(page, '#modal.hse-inspection-modal', '#hse-inspection-form [type=submit]', '.modal-header [data-command=close-modal]');
    evidence(viewport, 'hse-inspection-step0', metrics);
    assert.ok(metrics.scrollWidth <= metrics.clientWidth + 1, `hse dialog h-overflow ${metrics.scrollWidth}/${metrics.clientWidth}`);
    assert.ok(metrics.fieldsCount > 0 && metrics.fieldsMinFont >= 16, `hse step0 field fonts ${metrics.fieldsMinFont}`);
    assert.ok(metrics.submit.visibleInViewport, 'hse footer submit not visible');
    assert.ok(metrics.headerVisibleAfterScroll, 'hse header should stay visible (outside the scroll area)');
    await page.locator('#hse-inspection-form [data-step="1"]').tap();
    await page.locator('#hse-inspection-form [data-inspection-row]').first().waitFor();
    metrics = await dialogMetrics(page, '#modal.hse-inspection-modal', '#hse-inspection-form [type=submit]', '.modal-header [data-command=close-modal]');
    evidence(viewport, 'hse-inspection-step1', metrics);
    assert.ok(metrics.scrollWidth <= metrics.clientWidth + 1, `hse step1 h-overflow ${metrics.scrollWidth}/${metrics.clientWidth}`);
    assert.ok(metrics.submit.visibleInViewport && metrics.cancel.visibleInViewport, 'hse footer/header actions unreachable');
    assert.ok(metrics.headerVisibleAfterScroll, 'hse header should stay visible at step 1');
    await page.locator('#hse-inspection-form [data-result="ok"]').first().tap();
    const hseEscDirtyOpen = await pressEscape(page, '#modal.hse-inspection-modal');
    const hseBackdrop = await tapBackdrop(page, '#modal.hse-inspection-modal');
    evidence(viewport, 'hse-inspection-close', { escDirtyStillOpen: hseEscDirtyOpen, backdrop: hseBackdrop });
    assert.ok(hseEscDirtyOpen, 'Escape with a recorded check result must not close the inspection');
    await page.locator('#modal .modal-header [data-command=close-modal]').tap();
    await page.locator('#modal').waitFor({ state: 'hidden' });

    // Places: create dialog (short form, fits even 320x568 without scrolling).
    await page.evaluate(() => { location.hash = '#places'; });
    const placeCreate = page.locator('[data-place-action=create]');
    await placeCreate.waitFor({ state: 'attached' });
    await page.waitForFunction(() => !document.querySelector('[data-place-action="create"]').disabled);
    await placeCreate.tap();
    await page.locator('dialog.places-dialog').waitFor();
    metrics = await dialogMetrics(page, 'dialog.places-dialog', '[type=submit]', '[data-place-cancel]');
    evidence(viewport, 'places-create', metrics);
    assert.ok(metrics.scrollWidth <= metrics.clientWidth + 1, `places dialog h-overflow ${metrics.scrollWidth}/${metrics.clientWidth}`);
    assert.ok(metrics.fieldsCount > 0 && metrics.fieldsMinFont >= 16, `places field fonts ${metrics.fieldsMinFont}`);
    assert.ok(metrics.submit.visibleInViewport && metrics.cancel.visibleInViewport, 'places actions unreachable');
    await page.locator('dialog.places-dialog [name=name]').fill('Dirty place F21');
    const placesEscDirtyOpen = await pressEscape(page, 'dialog.places-dialog');
    const placesBackdrop = await tapBackdrop(page, 'dialog.places-dialog');
    evidence(viewport, 'places-create-close', { escDirtyStillOpen: placesEscDirtyOpen, backdrop: placesBackdrop });
    assert.ok(placesEscDirtyOpen, 'Escape with a dirty place name must not close (and lose) the dialog');
    assert.ok(!placesBackdrop.outside || placesBackdrop.stillOpen, 'backdrop tap must not close the places dialog');
    await page.locator('dialog.places-dialog [data-place-cancel]').tap();
    await page.waitForFunction(() => !document.querySelector('dialog.places-dialog')?.open);

    // Assets: seed places/asset through the real API (synthetic data only,
    // same shortcut as tests/browser-assets.cjs), then the decommission
    // dialog of the first asset.
    await page.evaluate(async () => {
      const siteId = document.querySelector('#site-select').value;
      const get = url => fetch(url).then(response => response.json());
      const post = (url, body, headers = {}) => fetch(url, {
        method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body),
      }).then(async response => ({ status: response.status, body: await response.json() }));
      let places = await get(`/api/places?siteId=${siteId}`);
      if (!Array.isArray(places) || !places.length) {
        const building = await post('/api/places', { siteId, name: 'Edificio F21', kind: 'building' });
        const floor = await post('/api/places', { siteId, name: 'Piano F21', kind: 'floor', parentId: building.body.id });
        await post('/api/places', { siteId, name: 'Sala F21', kind: 'room', parentId: floor.body.id });
        places = await get(`/api/places?siteId=${siteId}`);
      }
      const rooms = places.filter(place => place.kind === 'room');
      let assets = await get(`/api/assets?siteId=${siteId}`);
      if (!Array.isArray(assets) || !assets.length) {
        const created = await post('/api/assets', { siteId, tag: 'PUMP-F21', name: 'Pompa F21', category: 'Pompe', serialNumber: 'SN-F21' });
        await post(`/api/assets/${created.body.id}/install`, {
          placeId: rooms[0].id, effectiveAt: '2025-01-10T08:00:00.000Z', reason: 'Synthetic installation',
        }, { 'idempotency-key': crypto.randomUUID() });
        assets = await get(`/api/assets?siteId=${siteId}`);
      }
      if (!Array.isArray(assets) || !assets.length) throw new Error('F21 asset seed failed');
    });
    await page.evaluate(() => { location.hash = '#assets'; });
    await page.locator('[data-asset-open]').first().waitFor({ state: 'attached' });
    await page.locator('[data-asset-open]').first().tap();
    await page.locator('[data-asset-action=decommission]').waitFor({ state: 'attached' });
    await page.locator('[data-asset-action=decommission]').first().tap();
    await page.locator('dialog.assets-dialog[open]').waitFor();
    metrics = await dialogMetrics(page, 'dialog.assets-dialog', '[type=submit]', '[data-asset-cancel]');
    evidence(viewport, 'assets-decommission', metrics);
    assert.ok(metrics.scrollWidth <= metrics.clientWidth + 1, `assets dialog h-overflow ${metrics.scrollWidth}/${metrics.clientWidth}`);
    assert.ok(metrics.fieldsCount > 0 && metrics.fieldsMinFont >= 16, `assets field fonts ${metrics.fieldsMinFont}`);
    assert.ok(metrics.submit.visibleInViewport && metrics.cancel.visibleInViewport, 'assets actions unreachable');
    await page.locator('dialog.assets-dialog [name=reason]').fill('Dirty reason F21');
    const assetsEscDirtyOpen = await pressEscape(page, 'dialog.assets-dialog');
    const assetsBackdrop = await tapBackdrop(page, 'dialog.assets-dialog');
    evidence(viewport, 'assets-decommission-close', { escDirtyStillOpen: assetsEscDirtyOpen, backdrop: assetsBackdrop });
    assert.ok(assetsEscDirtyOpen, 'Escape with a dirty reason must not close (and lose) the dialog');
    assert.ok(!assetsBackdrop.outside || assetsBackdrop.stillOpen, 'backdrop tap must not close the assets dialog');
    await page.locator('dialog.assets-dialog [data-asset-cancel]').tap();
    await page.waitForFunction(() => !document.querySelector('dialog.assets-dialog')?.open);

    await checkNoPageOverflow(page);
    assert.deepEqual(errors, [], `Page errors at ${label}: ${errors.join(' | ')}`);
    console.log(`PASS long dialogs Chromium ${label}: task-form, hse-inspection, places-create, assets-decommission`);
  } finally {
    await context.close();
  }
}

async function run() {
  const { openDb, closeDb } = await import('../server/db.mjs');
  const { createServer } = await import('../server/http.mjs');
  const { seed } = await import('../server/seed.mjs');
  const { excludedModules } = await import('../server/module-access.mjs');
  // Reach the HSE inspection dialog only; the shipped exclusion stays in place
  // (tests/hse-exclusion.test.mjs pins it), as in tests/browser-hse.cjs.
  excludedModules.delete('hse');
  const db = await openDb(':memory:', { driver: 'sqlite' });
  const server = createServer(db, { production: false, staticDir: null, publicUrl: ORIGIN });
  let browser;
  try {
    await seed(db, { environment: 'test' });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    browser = await chromium.launch({
      headless: !process.env.HEADFUL,
      executablePath: process.env.CHROMIUM_PATH || undefined,
    });
    const apiUrl = `http://127.0.0.1:${server.address().port}`;
    for (const width of [320, 390]) await checkMobile(browser, apiUrl, width);
    for (const viewport of [{ width: 390, height: 844 }, { width: 320, height: 568 }]) {
      await checkLongDialogs(browser, apiUrl, viewport);
    }
  } finally {
    await browser?.close();
    if (server.listening) {
      server.closeAllConnections();
      await new Promise(resolve => server.close(resolve));
    }
    await closeDb(db);
  }
}

run().catch(error => { console.error(error); process.exitCode = 1; });
