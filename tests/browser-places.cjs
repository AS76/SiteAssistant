// Browser check of the Places screen (increment 2a).
// Same bootstrap as tests/browser-c03.cjs: in-memory server, demo fixtures,
// app shell served from disk with an explicit allowlist.
// Uso: NODE_PATH=<deps> node tests/browser-places.cjs
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { once } = require('node:events');

const ORIGIN = 'https://siteassistant.asassi.cloud';
const API_ORIGIN = 'https://api.siteassistant.asassi.cloud';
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

async function mappingFlow(page, { language, room, node }, writer) {
  if (await page.locator('html').getAttribute('lang') !== language) await page.locator('#language').click();
  await page.locator(`html[lang="${language}"]`).waitFor({ state: 'attached' });
  await page.evaluate(() => { location.hash = '#places'; });
  await page.locator(`[data-place-open="${room.id}"]`).click();
  const links = page.locator('[data-place-wbs-links]');
  await links.getByRole('heading', { name: language === 'it' ? 'Nodi WBS collegati' : 'Linked WBS', exact: true }).waitFor();
  const active = links.locator('[data-active=true]').filter({ hasText: node.wbs_code });
  const history = links.locator('[data-active=false]').filter({ hasText: node.wbs_code });
  if (writer) {
    const controls = links.locator('[data-wbs-place-add]');
    const add = async () => {
      await controls.locator('select').selectOption(node.id);
      await controls.locator('textarea').fill('Synthetic place mapping ' + 'x'.repeat(100));
      await controls.locator('[data-wbs-place-action=link]').click();
      await active.waitFor();
    };
    await add();
    await active.locator('textarea').fill('Synthetic scope completed');
    await active.locator('[data-wbs-place-action=unlink]').click();
    await history.waitFor();
    await add();
  } else {
    await active.waitFor();
    await history.waitFor();
    assert.equal(await links.locator('[data-wbs-place-action=link], [data-wbs-place-action=unlink]').count(), 0);
  }
  assert.match(await active.textContent(), language === 'it' ? /Livello/ : /Level/);
  assert.ok(await links.evaluate(element => element.scrollWidth <= element.clientWidth));
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
  const filter = page.locator('.places-filters [name=wbsId]');
  await filter.locator(`option[value="${node.id}"]`).waitFor({ state: 'attached' });
  const matches = page.waitForResponse(response => {
    const url = new URL(response.url());
    return url.pathname === '/api/places' && url.searchParams.get('wbs_id') === node.id;
  });
  await filter.selectOption(node.id);
  assert.equal((await matches).status(), 200);
  const visible = page.locator('[data-place-tree] [data-place-open]');
  await visible.first().waitFor();
  assert.deepEqual(await visible.evaluateAll(nodes => nodes.map(button => button.dataset.placeOpen)), [room.id]);
  await filter.selectOption('');
  await active.locator('[data-wbs-place-action=open]').click();
  await page.locator(`#wbs-form[data-id="${node.id}"]`).waitFor();
  await page.locator('#modal [data-wbs-place-links]').getByRole('heading').waitFor();
  await page.locator('#modal .modal-header [data-command=close-modal]').click();
}

async function main() {
  const env = await setup();
  try {
    const { createWbs } = await import('../server/wbs.mjs');
    const { createPlace } = await import('../server/places.mjs');
    const owner = await env.db.get("SELECT * FROM users WHERE email = 'owner@example.invalid'");
    for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
      const { page, context, errors } = await openSession(env, viewport);
      try {
        await signIn(page, 'owner', env.site);
        // No seed creates places: I create them through the API with the real session,
        // otherwise the view would show only the empty state.
        const created = await page.evaluate(async siteId => {
          const existing = await fetch(`/api/places?siteId=${siteId}`).then(response => response.json());
          if (Array.isArray(existing) && existing.length) return ['skip', 'skip', 'skip'];
          const post = (body) => fetch('/api/places', { method: 'POST',
            headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
            .then(async response => ({ status: response.status, body: await response.json() }));
          const building = await post({ siteId, name: 'Edificio A', kind: 'building' });
          const floor = await post({ siteId, name: 'Piano 1', kind: 'floor', parentId: building.body.id });
          const room = await post({ siteId, name: 'Sala pompe', kind: 'room', parentId: floor.body.id });
          return [building.status, floor.status, room.status];
        }, env.site.id);
        assert.ok(created.map(String).every(status => status === '201' || status === 'skip'), `Creazione luoghi: ${created.join(',')}`);
        await page.evaluate(() => { location.hash = '#places'; });
        await page.waitForFunction(() => location.hash === '#places');
        const tree = page.locator('[data-place-tree]').first();
        await tree.waitFor({ state: 'attached' });
        await page.locator('[data-place-tree] li, [data-place-tree] [data-place-id]').first().waitFor({ state: 'attached' });
        const count = await page.locator('[data-place-tree] li, [data-place-tree] [data-place-id]').count();
        assert.ok(count > 0, `Albero luoghi vuoto a ${viewport.width}px`);
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
        assert.ok(overflow <= 0, `Overflow orizzontale ${overflow}px a ${viewport.width}px`);
        assert.deepEqual(errors, [], `Errori di pagina: ${errors.join(' | ')}`);
        await page.screenshot({ path: `/tmp/places-${viewport.width}.png`, fullPage: false });
        await page.evaluate(() => { location.hash = '#tasks'; });
        await page.locator('#main [data-command="new-task"]').click();
        const selector = page.locator('#task-form [data-task-location-fields]');
        const search = selector.locator('[data-place]').getByRole('combobox');
        await search.waitFor({ state: 'visible' });
        const filtered = page.waitForResponse(response => {
          const url = new URL(response.url());
          return url.pathname === '/api/places' && url.searchParams.get('q') === 'pompe'
            && url.searchParams.get('status') === 'active' && url.searchParams.get('siteId') === env.site.id;
        });
        await search.fill('pompe');
        assert.equal((await filtered).status(), 200);
        const roomOption = selector.getByRole('option', { name: /Edificio A › Piano 1 › Sala pompe/ });
        await roomOption.waitFor({ state: 'visible' });
        await search.press('ArrowDown');
        await search.press('Enter');
        assert.match(await selector.locator('[name=placeId]').inputValue(), /^[0-9a-f-]{36}$/);
        await page.locator('#modal .modal-header [data-command=close-modal]').click();
        const mappings = [];
        for (const language of ['it', 'en']) {
          const suffix = `${viewport.width}-${language.toUpperCase()}`;
          const node = await createWbs(env.db, { site_id: env.site.id, wbs_code: `PLACE-${suffix}`, description: 'Synthetic mapping work' }, owner);
          const room = await createPlace(env.db, { siteId: env.site.id, kind: 'room', name: `Synthetic mapping room ${suffix}` }, owner);
          mappings.push({ language, node, room });
        }
        for (const mapping of mappings) await mappingFlow(page, mapping, true);
        await page.locator('[data-command=logout]').click();
        await page.locator('#login-form').waitFor();
        await signIn(page, 'viewer', env.site);
        for (const mapping of mappings) await mappingFlow(page, mapping, false);
        assert.deepEqual(errors, [], `Page errors: ${errors.join(' | ')}`);
        console.log(`PASS ${viewport.width}px: place tree, task selector and WBS mapping in IT/EN as owner and viewer`);
      } finally { await context.close(); }
    }
  } finally {
    await env.browser.close();
    await new Promise(resolve => env.server.close(resolve));
    await env.db.close();
  }
}

main().catch(error => { console.error('FAIL', error.message); process.exit(1); });
