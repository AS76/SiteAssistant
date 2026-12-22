// Browser check of the Assets screen (increment 2b).
// Same bootstrap as tests/browser-places.cjs: in-memory server, demo fixtures,
// app shell served from disk with an explicit allowlist.
// Uso: NODE_PATH=<deps> node tests/browser-assets.cjs
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { once } = require('node:events');

const ORIGIN = 'https://app.example.invalid';
const API_ORIGIN = 'https://api.example.invalid';
const appRoot = path.join(__dirname, '..', 'app');
const shell = ['index.html', 'app.mjs', 'api.mjs', 'webauthn-client.mjs', 'domain.mjs', 'navigation.mjs', 'hse-permissions.mjs',
  'dashboard-layout.mjs', 'certifications-expiring-ui.mjs', 'offline.mjs', 'storage-manifest.mjs', 'i18n.mjs', 'language.mjs', 'places-ui.mjs', 'place-selector.mjs', 'task-locations-ui.mjs', 'attachment-evidence-ui.mjs',
  'assets-ui.mjs', 'registry-ui.mjs', 'weekly-commitments-ui.mjs', 'exceptions-ui.mjs',
  'styles.css', 'fonts.css', 'manifest.webmanifest', 'assets/logo.svg'];

async function setup() {
  const { openDb } = await import('../server/db.mjs');
  const { createServer } = await import('../server/http.mjs');
  const { seed } = await import('../server/seed.mjs');
  const { provisionDemoFixture, withDemoEnvironment } = await import('./helpers/demo-seed.mjs');
  const { apply } = await import('../server/seed-demo.mjs');
  const db = await openDb(':memory:', { driver: 'sqlite' });
  await seed(db, { environment: 'test' });
  await provisionDemoFixture(db);
  await withDemoEnvironment(() => apply(db));
  const site = await db.get("SELECT * FROM sites WHERE code = 'FITT-03'");
  const server = createServer(db, { authBypassUser: '', production: false, staticDir: null,
    publicUrl: ORIGIN,
    mailer: async () => { throw new Error('Unexpected mail'); }, storage: {} });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
  return { db, server, browser, site, apiUrl: `http://127.0.0.1:${server.address().port}` };
}

async function openSession(env, viewport) {
  const context = await env.browser.newContext({ viewport, serviceWorkers: 'block', locale: 'it-IT' });
  const page = await context.newPage();
  page.setDefaultTimeout(15000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await context.route('**/*', async route => {
    const request = route.request(), url = new URL(request.url());
    if (url.pathname.startsWith('/api/')) {
      const response = await route.fetch({ url: `${env.apiUrl}${url.pathname}${url.search}`,
        headers: { ...request.headers(), origin: ORIGIN }, maxRedirects: 0 });
      return route.fulfill({ response });
    }
    if (![ORIGIN, API_ORIGIN].includes(url.origin)) return route.abort('blockedbyclient');
    const file = url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname.slice(1));
    if (!shell.includes(file) && !/^assets\/fonts\/[a-z0-9-]+\.woff2$/.test(file)) return route.abort('blockedbyclient');
    const contentType = ({ '.html': 'text/html', '.css': 'text/css', '.mjs': 'text/javascript',
      '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' })[path.extname(file)];
    return route.fulfill({ contentType, body: await fs.readFile(path.join(appRoot, file)) });
  });
  await page.goto(`${ORIGIN}/#today`);
  return { page, context, errors };
}

async function signIn(page, role, site) {
  await page.locator('#login-form [name=email]').fill(`${role}@example.invalid`);
  await page.locator('#login-form [name=password]').fill(`Local-${role}-5b!`);
  await page.locator('#login-form [type=submit]').click();
  await page.locator('#login-form').waitFor({ state: 'detached' });
  await page.locator(`#site-select option[value="${site.id}"]`).waitFor({ state: 'attached' });
  await page.selectOption('#site-select', site.id);
  await page.waitForFunction(() => !document.querySelector('#site-select').disabled);
}

// Creates places and assets with the page's real session, if they are not there yet.
async function seedAssets(page, siteId) {
  return page.evaluate(async siteId => {
    const get = (url) => fetch(url).then(r => r.json());
    const post = (url, body, headers = {}) => fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body) }).then(async r => ({ status: r.status, body: await r.json() }));

    let places = await get(`/api/places?siteId=${siteId}`);
    if (!Array.isArray(places) || !places.length) {
      const building = await post('/api/places', { siteId, name: 'Edificio A', kind: 'building' });
      const floor = await post('/api/places', { siteId, name: 'Piano 1', kind: 'floor', parentId: building.body.id });
      await post('/api/places', { siteId, name: 'Sala pompe', kind: 'room', parentId: floor.body.id });
      await post('/api/places', { siteId, name: 'Magazzino', kind: 'room', parentId: building.body.id });
      places = await get(`/api/places?siteId=${siteId}`);
    }
    const rooms = places.filter(p => p.kind === 'room');
    const existing = await get(`/api/assets?siteId=${siteId}`);
    if (Array.isArray(existing) && existing.length) {
      return { places: places.length, assets: existing.length, first: existing[0].tag,
        roomName: rooms[0]?.name ?? null };
    }
    const a = await post('/api/assets', { siteId, tag: 'PUMP-01', name: 'Pompa centrifuga', category: 'Pompe',
      serialNumber: 'SN-1001', manufacturer: 'Acme', model: 'X200',
      warrantyStart: '2025-01-10', warrantyEnd: '2027-01-10', warrantyProvider: 'Acme Service' });
    if (a.status !== 201) throw new Error(`Creazione asset: ${a.status}`);
    const installation = await post(`/api/assets/${a.body.id}/install`, {
      placeId: rooms[0].id, effectiveAt: '2025-01-10T08:00:00.000Z', reason: 'Synthetic installation',
    }, { 'idempotency-key': crypto.randomUUID() });
    if (installation.status !== 200) throw new Error(`Installazione asset: ${installation.status}`);
    const b = await post('/api/assets', { siteId, tag: 'PUMP-02', name: 'Pompa sommergibile', category: 'Pompe',
      status: 'planned', serialNumber: 'SN-2002' });
    if (b.status !== 201) throw new Error(`Creazione asset: ${b.status}`);
    const list = await get(`/api/assets?siteId=${siteId}`);
    return { places: places.length, assets: list.length, first: list[0].tag, roomName: rooms[0].name };
  }, siteId);
}

async function main() {
  const env = await setup();
  const report = [];
  try {
    for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
      const { page, context, errors } = await openSession(env, viewport);
      try {
        await signIn(page, 'owner', env.site);
        const seeded = await seedAssets(page, env.site.id);
        assert.ok(seeded.assets >= 2, `Assets not created: ${JSON.stringify(seeded)}`);

        await page.evaluate(() => { location.hash = '#assets'; });
        await page.waitForFunction(() => location.hash === '#assets');
        await page.locator('.assets-view').waitFor({ state: 'attached' });
        await page.locator('[data-asset-open]').first().waitFor({ state: 'attached' });

        // 1. Full list.
        const listed = await page.locator('[data-asset-open]').count();
        assert.ok(listed >= 2, `Asset list incomplete at ${viewport.width}px: ${listed}`);

        // 2. Search: the tag filter narrows the results.
        await page.locator('[name=assetSearch]').fill('PUMP-02');
        const narrowed = await page.locator('[data-asset-open]').count();
        assert.equal(narrowed, 1, `Search does not filter at ${viewport.width}px: ${narrowed}`);
        await page.locator('[name=assetSearch]').fill('');

        // 3. Status filter.
        await page.selectOption('[name=assetStatus]', 'planned');
        const planned = await page.locator('[data-asset-open]').count();
        assert.equal(planned, 1, `Status filter not applied: ${planned}`);
        await page.selectOption('[name=assetStatus]', '');

        // 4. Record with location history: open the first installed asset.
        const installedRow = page.locator('[data-asset-open]', { hasText: 'PUMP-01' }).first();
        await installedRow.click();
        const detail = page.locator('[data-asset-detail]');
        await detail.locator('h2', { hasText: 'PUMP-01' }).waitFor({ state: 'attached' });
        const detailText = await detail.innerText();
        if (process.env.SA_DEBUG) console.log('DETAIL>>>', detailText.replace(/\n/g, ' | ').slice(0, 800));
        for (const expected of ['SN-1001', 'Acme', 'X200', 'Edificio A', seeded.roomName]) {
          assert.ok(detailText.includes(expected), `Record missing «${expected}» at ${viewport.width}px`);
        }
        const historyItems = await detail.locator(':scope > .places-history li').count();
        assert.ok(historyItems >= 1, `Location history empty at ${viewport.width}px`);

        // 5. Actions per role: an owner sees the buttons, a viewer does not.
        const ownerActions = await detail.locator('[data-asset-action]').count();
        assert.ok(ownerActions >= 1, `Owner without actions at ${viewport.width}px`);

        // 6. Decommission dialog with a mandatory reason (without submitting).
        await page.locator('[data-asset-action=decommission]').click();
        const dialog = page.locator('dialog.assets-dialog[open]');
        await dialog.waitFor({ state: 'attached' });
        const submit = dialog.locator('button[type=submit]');
        await submit.click();
        // The reason is mandatory: native validation blocks the submit, the dialog stays open
        // and the asset does not change status.
        assert.ok(await dialog.isVisible(), `Decommission without a reason closed the dialog at ${viewport.width}px`);
        const statusAfter = await page.evaluate(async siteId => {
          const list = await fetch(`/api/assets?siteId=${siteId}`).then(r => r.json());
          return (list.find(a => a.tag === 'PUMP-01') || {}).status;
        }, env.site.id);
        assert.equal(statusAfter, 'installed', `Status changed without a reason: ${statusAfter}`);
        await dialog.locator('[data-asset-cancel]').click();
        await dialog.waitFor({ state: 'detached' }).catch(() => {});
        await page.locator('dialog.assets-dialog:not([open])').waitFor({ state: 'attached' }).catch(() => {});

        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
        assert.ok(overflow <= 0, `Horizontal overflow ${overflow}px at ${viewport.width}px`);
        assert.deepEqual(errors, [], `Page errors: ${errors.join(' | ')}`);
        await page.screenshot({ path: `/tmp/assets-${viewport.width}.png`, fullPage: false });
        report.push(`PASS ${viewport.width}px: ${listed} assets, 1 after search, record with ${historyItems} locations, ${ownerActions} actions, no overflow, no JS errors`);
      } finally { await context.close(); }
    }

    // Replace through the card and navigate both ways through the saved link.
    {
      const { page, context, errors } = await openSession(env, { width: 390, height: 844 });
      try {
        await signIn(page, 'owner', env.site);
        await page.evaluate(() => { location.hash = '#assets'; });
        await page.locator('[data-asset-list] [data-asset-open]', { hasText: 'PUMP-01' }).click();
        const detail = page.locator('[data-asset-detail]');
        const dialog = page.locator('dialog.assets-dialog[open]');
        await detail.locator('[data-asset-action=replace]').click();
        const successor = dialog.locator('[name=successorId]');
        const option = successor.locator('option', { hasText: 'PUMP-02' });
        await option.waitFor({ state: 'attached' });
        await successor.selectOption(await option.getAttribute('value'));
        await dialog.locator('[name=reason]').fill('Synthetic replacement');
        await dialog.locator('[name=when]').fill('2025-01-09T09:00:00.000');
        await dialog.locator('button[type=submit]').click();
        await dialog.getByText('La sostituzione non può precedere l’installazione o la sostituzione precedente.').waitFor();
        await dialog.locator('[name=when]').fill('2025-01-11T09:00:00.000');
        await dialog.locator('button[type=submit]').click();
        await dialog.waitFor({ state: 'detached' });
        await page.getByText('Asset registrato come sostituito.', { exact: true }).waitFor();
        const forward = detail.locator('[data-asset-open]', { hasText: 'PUMP-02' });
        await forward.waitFor({ state: 'visible' });
        assert.match(await detail.innerText(), /SN-1001/);
        await detail.locator('[data-asset-action=proposeTagTransfer]').click();
        await dialog.locator('button[type=submit]').click();
        await dialog.waitFor({ state: 'detached' });
        await forward.click();
        await detail.locator('h2', { hasText: 'PUMP-02' }).waitFor({ state: 'visible' });
        assert.match(await detail.innerText(), /SN-2002/);
        await detail.locator('[data-asset-open]', { hasText: 'PUMP-01' }).click();
        await detail.locator('h2', { hasText: 'PUMP-01' }).waitFor({ state: 'visible' });
        assert.equal(await detail.locator('[data-asset-action=proposeTagTransfer]').count(), 0);
        const outgoingId = await page.locator('[data-asset-list] [data-asset-open]', { hasText: 'PUMP-01' }).getAttribute('data-asset-open');
        const archived = await page.evaluate(async id => {
          const response = await fetch(`/api/assets/${id}/archive`, { method: 'POST', headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ reason: 'Synthetic archiving' }) });
          return response.status;
        }, outgoingId);
        assert.equal(archived, 200);
        assert.deepEqual(errors, [], `Page errors: ${errors.join(' | ')}`);
        report.push('PASS replacement card: both links navigate, serial numbers stay visible, one proposal recorded');
      } finally { await context.close(); }
    }

    for (const role of ['viewer', 'verifier']) {
      const { page, context, errors } = await openSession(env, { width: 1440, height: 900 });
      try {
        await signIn(page, role, env.site);
        await page.evaluate(() => { location.hash = '#assets'; });
        await page.locator('[name=includeArchived]').check();
        await page.locator('[data-asset-list] [data-asset-open]', { hasText: 'PUMP-01' }).click();
        const detail = page.locator('[data-asset-detail]');
        const history = detail.locator('[data-asset-history]');
        for (const [title, reason, effectiveAt] of [
          ['Installazione', 'Synthetic installation', '2025-01-10T08:00:00.000Z'],
          ['Sostituzione', 'Synthetic replacement', '2025-01-11T09:00:00.000Z'],
          ['Archiviazione', 'Synthetic archiving', null],
        ]) {
          const event = history.locator('li').filter({ has: page.getByText(title, { exact: true }) });
          await event.waitFor();
          const summary = await event.innerText();
          assert.match(summary, /Demo owner/);
          assert.ok(summary.includes(reason));
          const time = await event.getByText('Data e ora effettive').locator('..').locator('time').getAttribute('datetime');
          if (effectiveAt) assert.equal(time, effectiveAt);
          else assert.match(time, /^\d{4}-\d{2}-\d{2}T.*Z$/);
        }
        assert.equal(await detail.locator('[data-asset-action]').count(), 0);
        await detail.locator('[data-asset-open]', { hasText: 'PUMP-02' }).click();
        await detail.locator('h2', { hasText: 'PUMP-02' }).waitFor();
        assert.equal(await detail.locator('[data-asset-action]').count(), 0);
        assert.deepEqual(errors, [], `Errori di pagina (${role}): ${errors.join(' | ')}`);
        report.push(`PASS ${role}: audit leggibile e nessuna azione di mutazione`);
      } finally { await context.close(); }
    }

    for (const line of report) console.log(line);
  } finally {
    await env.browser.close();
    await new Promise(resolve => env.server.close(resolve));
    await env.db.close();
  }
}

main().catch(error => { console.error('FAIL', error.message); process.exit(1); });
