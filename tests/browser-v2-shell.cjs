// V2-B/C shell and La Regia measurements: real Chromium metrics for the compact
// chrome and for the first operational block, its 48px action, DOM order,
// bordered descendants and per-row state-badge density. The blocked task is a
// fixture in a seeded in-memory backend; the test never touches deployment.
//
// Usage:
//   node tests/browser-v2-shell.cjs             # assert the V2-B contract
//   node tests/browser-v2-shell.cjs --baseline  # print metrics, no assertions
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { once } = require('node:events');
const { join } = require('node:path');

const EVIDENCE = process.env.V2C_EVIDENCE || process.env.V2B_EVIDENCE || join('/root/.openclaw/workspace/main/.openclaw/tmp/opencode', 'v2c-evidence');
const BASELINE = process.argv.includes('--baseline');

// Single page-side collector: Playwright cannot serialize functions as
// evaluate arguments, so every probe lives in this one function body.
function collectMetrics() {
  const box = el => el?.getBoundingClientRect();
  const visible = el => el && getComputedStyle(el).display !== 'none';
  const height = el => (visible(el) ? box(el).height : 0);
  const out = {
    topbar: height(document.querySelector('.topbar')) || -1,
    context: height(document.querySelector('.topbar-context')) || -1,
    viewRow: height(document.querySelector('.topbar-view')) || -1,
    hubRow: height(document.querySelector('#navigation')) || -1,
    subnav: height(document.querySelector('#hub-subnav')),
    todayHead: height(document.querySelector('.today-head')) || -1,
    pageHead: height(document.querySelector('.notebook-page-head')) || -1,
    h1Top: (() => { const b = box(document.querySelector('#main h1')); return b ? b.top : -1; })(),
    scrollY: window.scrollY,
    overflow: document.documentElement.scrollWidth - innerWidth,
    siteSelect: height(document.querySelector('#site-select')) || -1,
  };
  const firstBlock = document.querySelector('.today-block, .calm-banner, .today-partial');
  const firstBox = box(firstBlock);
  out.firstBlock = firstBox ? { top: firstBox.top, height: firstBox.height } : null;
  const primary = document.querySelector('.today-block .notebook-primary, .calm-banner .notebook-primary');
  const primaryBox = box(primary);
  out.primaryCta = primaryBox ? { top: primaryBox.top, bottom: primaryBox.bottom, width: primaryBox.width, height: primaryBox.height,
    inside: primaryBox.top >= 0 && primaryBox.bottom <= innerHeight } : null;
  const orderedAreas = ['.today-blocker-area', '.today-verify-area', '.today-work-area', '.today-aside-area', '.today-quick-area']
    .map(selector => document.querySelector(selector));
  out.regiaDomOrder = orderedAreas.every((el, index) => index === 0 || (el && orderedAreas[index - 1]
    && Boolean(orderedAreas[index - 1].compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING)));
  out.regiaRows = [...document.querySelectorAll('.today-content .op-row')].map(row => ({
    badges: row.querySelectorAll('.badge, .notebook-state').length,
    borderedDescendants: [...row.querySelectorAll('*')].filter(el => !el.closest('.badge, .notebook-state') && !['svg', 'path', 'circle', 'rect'].includes(el.tagName.toLowerCase()) && ['Top', 'Right', 'Bottom', 'Left']
      .some(side => parseFloat(getComputedStyle(el)[`border${side}Width`]) > 0)).map(el => `${el.tagName}.${el.className}`),
  }));
  const title = document.querySelector('.today-block-title');
  const consequence = document.querySelector('.today-block-consequence');
  const action = document.querySelector('.today-block .notebook-primary');
  out.regiaSequence = Boolean(title && consequence && action
    && title.compareDocumentPosition(consequence) & Node.DOCUMENT_POSITION_FOLLOWING
    && consequence.compareDocumentPosition(action) & Node.DOCUMENT_POSITION_FOLLOWING);
  out.regiaMetadata = document.querySelector('.today-block-details')?.textContent || '';
  out.regiaGrid = document.querySelector('.today-grid') ? getComputedStyle(document.querySelector('.today-grid')).gridTemplateColumns : '';
  const nav = document.querySelector('#navigation');
  out.bottomBar = visible(nav) && getComputedStyle(nav).position === 'fixed'
    ? (() => { const b = box(nav); return { top: b.top, height: b.height, inside: b.bottom <= innerHeight + 0.5 }; })()
    : null;
  out.bottomSlots = [...document.querySelectorAll('#navigation > a, #navigation > .nav-more')]
    .filter(visible)
    .map(el => {
      const b = box(el);
      const span = el.querySelector('span');
      const lineHeight = span ? parseFloat(getComputedStyle(span).lineHeight) || 13 : 13;
      return { w: b.width, h: b.height, labelLines: span ? Math.ceil(span.scrollHeight / lineHeight - 0.2) : 1 };
    });
  out.subnavTargets = [...document.querySelectorAll('#hub-subnav a')].filter(visible).map(el => box(el).height);
  out.shortcutTargets = [...document.querySelectorAll('.overview-shortcuts a')].filter(visible).map(el => box(el).height);
  out.reportingTarget = [...document.querySelectorAll('.settings-reporting a')].filter(visible).map(el => box(el).height);
  // B2: the Oggi rows and the handover link must not inherit the notebook
  // button border; the blocked badge must keep its intrinsic width.
  const border = sel => {
    const el = document.querySelector(sel);
    if (!el) return null;
    return { borderTop: getComputedStyle(el).borderTopWidth, background: getComputedStyle(el).backgroundColor };
  };
  const badgeEl = document.querySelector('.today-block-head .notebook-state');
  out.rowBorders = {
    workRow: border('.work-row-main'),
    handover: border('.handover-open'),
    badge: badgeEl ? (() => {
      const b = box(badgeEl);
      return { width: b.width, scrollWidth: badgeEl.scrollWidth, stretched: b.width > badgeEl.scrollWidth + 2 };
    })() : null,
  };
  out.navHidden = { nav: nav.hidden, subnav: document.querySelector('#hub-subnav').hidden };
  return out;
}

function evaluateAll(page) {
  return page.evaluate(collectMetrics);
}

// Chrome tap targets: every visible control in the header rows.
function visibleTargets() {
  return [...document.querySelectorAll('.topbar button, .topbar a, .topbar select')]
    .filter(el => {
      const box = el.getBoundingClientRect();
      return box.width > 0 && box.height > 0 && getComputedStyle(el).display !== 'none';
    })
    .map(el => {
      const box = el.getBoundingClientRect();
      return { id: el.id || el.className, w: box.width, h: box.height };
    });
}

async function shot(page, name) {
  fs.mkdirSync(EVIDENCE, { recursive: true });
  await page.screenshot({ path: join(EVIDENCE, `${name}.png`), fullPage: false });
}

// The page is served from the configured public origin, exactly like the
// deployed demo, and /api requests are proxied to the in-memory backend with
// the public origin header. This keeps the same-origin write guard honest and
// lets the HttpOnly session cookie work. The test never touches the deployed
// service: every byte is intercepted and answered locally.
const ORIGIN = 'https://app.example.test';
const APP_DIR = join(__dirname, '../app');

async function newAppPage(browser, contextOptions, apiUrl) {
  const context = await browser.newContext(contextOptions);
  await context.route('**/*', async route => {
    const request = route.request(), url = new URL(request.url());
    if (url.origin === 'https://api.example.test' || url.origin === ORIGIN) {
      if (url.pathname.startsWith('/api/')) {
        // Proxy with the Node fetch directly: route.fetch responses can be
        // disposed when the page navigates mid-request.
        const headers = { origin: ORIGIN };
        for (const key of ['cookie', 'content-type']) {
          const value = request.headers()[key];
          if (value) headers[key] = value;
        }
        const upstream = await fetch(`${apiUrl}${url.pathname}${url.search}`, {
          method: request.method(),
          headers,
          body: ['GET', 'HEAD'].includes(request.method()) ? undefined : (request.postDataBuffer() || null),
          redirect: 'manual',
        });
        const body = Buffer.from(await upstream.arrayBuffer());
        const responseHeaders = {};
        for (const [key, value] of upstream.headers) responseHeaders[key] = value;
        return route.fulfill({ status: upstream.status, headers: responseHeaders, body });
      }
    }
    if (url.origin === ORIGIN) {
      const file = url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname.slice(1));
      const path = join(APP_DIR, file);
      if (path.startsWith(APP_DIR) && (await fs.promises.stat(path).then(() => true, () => false))) {
        const body = await fs.promises.readFile(path);
        const contentType = path.endsWith('.html') ? 'text/html' : path.endsWith('.css') ? 'text/css'
          : path.endsWith('.js') || path.endsWith('.mjs') ? 'text/javascript'
          : path.endsWith('.json') ? 'application/json' : path.endsWith('.svg') ? 'image/svg+xml' : 'application/octet-stream';
        return route.fulfill({ contentType, body });
      }
      return route.fulfill({ status: 404, body: '' });
    }
    return route.abort();
  });
  const page = await context.newPage();
  return { context, page };
}

async function login(page) {
  await page.locator('#login-form [name=email]').fill('owner@example.invalid');
  await page.locator('#login-form [name=password]').fill('Local-owner-5b!');
  await page.locator('#login-form [type=submit]').click();
  await page.locator('#login-form').waitFor({ state: 'detached' });
  await page.locator('#navigation').waitFor();
  await page.waitForFunction(() => {
    const select = document.querySelector('#site-select');
    return select && !select.disabled && select.options.length && document.querySelector('.today-content');
  });
  const qaSite = await page.locator('#site-select option').evaluateAll(options =>
    options.find(option => option.textContent.includes('Borgo Nuvolario'))?.value);
  assert.ok(qaSite, 'synthetic FITT-01 option is available');
  if (await page.locator('#site-select').inputValue() !== qaSite) await page.locator('#site-select').selectOption(qaSite);
  await page.waitForFunction(expected => document.querySelector('#site-select').value === expected
    && document.querySelector('#topbar-code').textContent.trim() === 'FITT-01' && document.querySelector('.today-content'), qaSite);
}

async function go(page, hash) {
  await page.evaluate(value => { location.hash = value; }, hash);
  await page.waitForTimeout(150);
}

// The chrome is synchronous; the view content loads asynchronously, so the
// metric probes wait for the view's landmark before measuring.
async function waitForView(page, selector) {
  await page.waitForSelector(selector, { timeout: 20000 });
  await page.waitForTimeout(80);
}

const report = [];
function record(label, metrics) {
  report.push({ label, ...metrics });
  if (BASELINE) console.log(`\n== ${label} ==\n${JSON.stringify(metrics, null, 1)}`);
}

// Thresholds of the V2-B contract (ux-corrections-spec A/B, max-v2 §4).
const LIMITS = {
  mobile: {
    390: { topbar: 92, context: [40, 44], viewRow: [44, 48] },
    320: { topbar: 104, context: [40, 44], viewRow: [44, 48] },
  },
  tablet: { contextPlusHub: 90, subnavMin: 44 },
  desktop: { topbarWithSubnav: 128, topbarWithout: 92, context: [40, 44], hubRow: [48, 52], subnavMax: 37,
    todayHead: 56, firstH1: 205 },
};

function inRange(value, [low, high], what) {
  assert.ok(value >= low && value <= high, `${what}: ${value}px outside ${low}–${high}px`);
}

async function checkMobile(browser, apiUrl, width) {
  const viewportHeight = width === 320 ? 640 : 844;
  const { context, page } = await newAppPage(browser, { viewport: { width, height: viewportHeight }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 }, apiUrl);
  try {
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(ORIGIN);
    await login(page);
    await go(page, '#today');
    await waitForView(page, '#main .today-block .notebook-primary');
    const m = await evaluateAll(page);
    record(`mobile ${width}x${viewportHeight} today`, m);
    if (!BASELINE) {
      assert.equal(errors.length, 0, `page errors: ${errors.join(' | ')}`);
      assert.ok(m.overflow <= 0, `UX-A5 overflow ${m.overflow}px at ${width}`);
      assert.ok(m.topbar <= LIMITS.mobile[width].topbar, `UX-A1 chrome ${m.topbar}px > ${LIMITS.mobile[width].topbar}px at ${width}`);
      inRange(m.context, LIMITS.mobile[width].context, `UX-A2 context row at ${width}`);
      inRange(m.viewRow, LIMITS.mobile[width].viewRow, `view row at ${width}`);
      assert.ok(m.siteSelect <= 45, `UX-A2 site select wraps at ${width}: ${m.siteSelect}px`);
      const bar = m.bottomBar;
      assert.ok(bar, 'bottom bar must be position:fixed');
      assert.ok(bar.height >= 56 && bar.inside, `UX-A6 bottom bar ${bar.height}px fixed and inside the viewport`);
      assert.equal(m.bottomSlots.length, 6, 'UX-A6 six slots');
      for (const slot of m.bottomSlots) {
        assert.ok(slot.w >= 44 && slot.h >= 44, `UX-A4 slot ${slot.w}x${slot.h}px`);
        assert.equal(slot.labelLines, 1, 'UX-A6 label stays on one line');
      }
      // Chrome tap targets: every visible control in the two header rows.
      const targets = await page.evaluate(visibleTargets);
      for (const target of targets) assert.ok(target.w >= 44 && target.h >= 44, `UX-A4 target ${target.id} ${target.w}x${target.h}px`);
      // UX-A3: the first real problem and its complete action are immediately
      // available; 320 additionally has the shorter 640px field viewport.
      assert.ok(m.firstBlock && m.firstBlock.top <= 165, `UX-A3 first block Y ${m.firstBlock?.top}px at ${width}`);
      assert.ok(m.primaryCta && m.primaryCta.inside && m.primaryCta.height >= 48, `UX-A3 CTA outside viewport or undersized: ${JSON.stringify(m.primaryCta)}`);
      if (width === 390) assert.ok(m.primaryCta.bottom <= 440, `UX-A3 CTA bottom ${m.primaryCta.bottom}px > 440px`);
      assert.equal(m.regiaDomOrder, true, 'blocker → verification → work → KPI → quick/queue DOM order');
      assert.equal(m.regiaSequence, true, 'UX-B4 title → consequence → primary action order');
      assert.ok(m.regiaRows.every(row => row.badges <= 1), `UX-B3 multiple badges in ${JSON.stringify(m.regiaRows)}`);
      assert.ok(m.regiaRows.every(row => row.borderedDescendants.length === 0), `UX-B2 nested borders ${JSON.stringify(m.regiaRows)}`);
      for (const labels of [['Area / asset'], ['Codice WBS', 'WBS code'], ['Impresa esecutrice', 'Executing company'], ['Scadenza', 'Due date'], ['Motivo del blocco', 'Block reason']]) {
        assert.ok(labels.some(label => m.regiaMetadata.includes(label)), `UX-B5 metadata ${labels.join('/')} unavailable`);
      }
    }
    await shot(page, `v2c-mobile-${width}-today`);
  } catch (error) {
    await shot(page, `v2c-mobile-${width}-failure`);
    console.error(`Regia fixture failed at ${width}px; selected site: ${await page.locator('#site-select').inputValue().catch(() => 'unavailable')}`);
    throw error;
  } finally {
    await context.close();
  }
}

async function checkDesktop(browser, apiUrl, width, height) {
  const { context, page } = await newAppPage(browser, { viewport: { width, height } }, apiUrl);
  try {
    await page.goto(ORIGIN);
    await login(page);
    await go(page, '#today');
    await waitForView(page, '#main .today-block .notebook-primary');
    const m = await evaluateAll(page);
    record(`desktop ${width}x${height} today`, m);
    if (!BASELINE) {
      assert.ok(m.overflow <= 0, `UX-A5 overflow ${m.overflow}px at ${width}`);
      // UX-B1: with the Regia sub-strip (two visible views) the chrome stays <= 128.
      assert.ok(m.subnav > 0, 'sub-strip visible for the two-view Regia hub');
      assert.ok(m.topbar <= LIMITS.desktop.topbarWithSubnav, `UX-B1 chrome ${m.topbar}px > ${LIMITS.desktop.topbarWithSubnav}px`);
      inRange(m.context, LIMITS.desktop.context, 'context bar height');
      inRange(m.hubRow, LIMITS.desktop.hubRow, 'hub bar height');
      assert.ok(m.subnav >= 36 && m.subnav <= LIMITS.desktop.subnavMax,
        `desktop sub-strip stays 36px (fine pointer): ${m.subnav}px`);
      assert.ok(m.todayHead <= LIMITS.desktop.todayHead, `page-head ${m.todayHead}px > ${LIMITS.desktop.todayHead}px`);
      // B2: no inherited button border on the Oggi rows, badge not stretched.
      const borders = m.rowBorders;
      if (borders.workRow) assert.equal(borders.workRow.borderTop, '0px', `B2 work-row border ${borders.workRow.borderTop}`);
      if (borders.handover) assert.equal(borders.handover.borderTop, '0px', `B2 handover border ${borders.handover.borderTop}`);
      if (borders.badge) assert.ok(!borders.badge.stretched, `B2 blocked badge stretched to ${borders.badge.width}px`);
      const columns = m.regiaGrid.split(' ').map(parseFloat);
      assert.equal(columns.length, 2, `desktop Regia columns: ${m.regiaGrid}`);
      assert.ok(Math.abs(columns[0] / columns[1] - 1.55) < 0.02, `Regia grid ratio ${columns[0]} / ${columns[1]} (computed: ${m.regiaGrid})`);
      assert.equal(m.regiaDomOrder, true, 'desktop preserves the operational DOM sequence');
      assert.equal(m.regiaSequence, true, 'UX-B4 desktop title → consequence → action');
      assert.ok(m.regiaRows.every(row => row.badges <= 1), `UX-B3 desktop badges ${JSON.stringify(m.regiaRows)}`);
      assert.ok(m.regiaRows.every(row => row.borderedDescendants.length === 0), `UX-B2 desktop nested borders ${JSON.stringify(m.regiaRows)}`);
      // B4: overview shortcuts and the settings reporting link reach 44px.
      await go(page, '#overview');
      await waitForView(page, '.overview-shortcuts a');
      const s = await evaluateAll(page);
      for (const h of s.shortcutTargets) assert.ok(h >= 44, `B4 overview shortcut ${h}px`);
      // The settings reporting link lives in the settings modal (D4: its
      // second entry point after the overview).
      await go(page, '#settings');
      await waitForView(page, '#main h1');
      await page.locator('#settings-button').click();
      await waitForView(page, '.settings-reporting a');
      const r = await evaluateAll(page);
      for (const h of r.reportingTarget) assert.ok(h >= 44, `B4 settings reporting link ${h}px`);
      await page.keyboard.press('Escape');
      await page.waitForSelector('#modal', { state: 'hidden' });
      // UX-B1 without sub-strip: a hub-less destination keeps the chrome <= 92.
      await go(page, '#sites');
      await waitForView(page, '#main h1');
      const w = await evaluateAll(page);
      assert.equal(w.subnav, 0, 'sites has no hub: sub-strip suppressed');
      assert.ok(w.topbar <= LIMITS.desktop.topbarWithout, `UX-B1 chrome without sub-strip ${w.topbar}px > ${LIMITS.desktop.topbarWithout}px`);
      // B1: scroll down on a long view, switch view, and the content returns
      // to the top under the sticky top bar instead of hiding the heading.
      await go(page, '#today');
      await waitForView(page, '#main .today-head h1');
      // The compact Regia can fit in a 900px viewport. Keep the scroll-return
      // regression meaningful by using a shorter viewport for this interaction.
      await page.setViewportSize({ width, height: 600 });
      await page.evaluate(() => window.scrollTo(0, 600));
      assert.ok((await page.evaluate(() => window.scrollY)) > 0, 'B1 precondition: the view is scrolled');
      await go(page, '#tasks');
      await waitForView(page, '#main h1');
      const b = await evaluateAll(page);
      assert.equal(b.scrollY, 0, `B1 scrollY ${b.scrollY} after route change`);
      const topbarBottom = await page.evaluate(() => document.querySelector('.topbar').getBoundingClientRect().bottom);
      assert.ok(b.h1Top >= topbarBottom - 1, `B1 h1 at ${b.h1Top}px hidden under the ${topbarBottom}px sticky top bar`);
      assert.ok(b.h1Top < topbarBottom + 80, `B1 h1 at ${b.h1Top}px looks detached from the top bar`);
    }
    await shot(page, `v2b-${width}x${height}-today`);
  } finally {
    await context.close();
  }
}

async function checkTablet(browser, apiUrl, width, height) {
  const { context, page } = await newAppPage(browser, { viewport: { width, height }, isMobile: width < 1024, hasTouch: width < 1024 }, apiUrl);
  try {
    await page.goto(ORIGIN);
    await login(page);
    await go(page, '#today');
    await waitForView(page, '#main .today-head h1');
    const m = await evaluateAll(page);
    record(`tablet ${width}x${height} today`, m);
    if (!BASELINE) {
      assert.ok(m.overflow <= 0, `UX-A5 overflow ${m.overflow}px at ${width}`);
      assert.ok(m.context + m.hubRow <= LIMITS.tablet.contextPlusHub + 2, `context ${m.context} + hub ${m.hubRow} exceed ${LIMITS.tablet.contextPlusHub}px`);
      // B4: touch targets in the sub-strip grow to 44px between 640 and 1023.
      for (const h of m.subnavTargets) assert.ok(h >= LIMITS.tablet.subnavMin, `B4 sub-strip link ${h}px at ${width}`);
    }
    await shot(page, `v2b-tablet-${width}-today`);
  } finally {
    await context.close();
  }
}

async function checkCover(browser, apiUrl, width, height, mobile) {
  const { context, page } = await newAppPage(browser, { viewport: { width, height }, isMobile: mobile, hasTouch: mobile }, apiUrl);
  try {
    await page.goto(ORIGIN);
    await page.locator('#login-form').waitFor();
    const m = await evaluateAll(page);
    record(`cover ${width}x${height}`, m);
    if (!BASELINE) {
      assert.ok(m.navHidden.nav && m.navHidden.subnav, 'cover keeps the shell navigation hidden');
      assert.ok(m.overflow <= 0, `cover overflow ${m.overflow}px`);
      const background = await page.evaluate(() => getComputedStyle(document.querySelector('.topbar')).backgroundColor);
      assert.equal(background, 'rgb(28, 36, 33)', `cover masthead background ${background}`);
    }
    await shot(page, `v2b-cover-${width}`);
  } finally {
    await context.close();
  }
}

async function run() {
  const { openDb, closeDb } = await import('../server/db.mjs');
  const { createServer } = await import('../server/http.mjs');
  const { seed } = await import('../server/seed.mjs');
  const { transitionTask } = await import('../server/repository.mjs');
  const db = await openDb(':memory:', { driver: 'sqlite' });
  const server = createServer(db, {
    production: false, staticDir: join(__dirname, '../app'),
    mailer: async () => {}, ownerEmail: 'owner@example.invalid',
    publicUrl: 'https://app.example.test',
  });
  let browser;
  try {
    await seed(db);
    const fixture = await db.get("SELECT tasks.id FROM tasks JOIN sites ON sites.id = tasks.site_id WHERE sites.code = 'FITT-01' ORDER BY tasks.created_at, tasks.id LIMIT 1");
    await transitionTask(db, fixture.id, { to: 'blocked', actor: 'Synthetic V2-C QA', reason: 'Synthetic access blocker for La Regia field-first measurements' });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const apiUrl = `http://127.0.0.1:${server.address().port}`;
    browser = await chromium.launch({
      headless: !process.env.HEADFUL,
      executablePath: process.env.CHROMIUM_PATH || undefined,
      args: ['--no-sandbox', '--disable-dev-shm-usage'],
    });
    await checkCover(browser, apiUrl, 1440, 900, false);
    await checkCover(browser, apiUrl, 390, 844, true);
    await checkMobile(browser, apiUrl, 390);
    await checkMobile(browser, apiUrl, 320);
    await checkTablet(browser, apiUrl, 640, 900);
    await checkTablet(browser, apiUrl, 834, 1112);
    await checkDesktop(browser, apiUrl, 1440, 900);
    await checkDesktop(browser, apiUrl, 1024, 768);
    if (BASELINE) {
      fs.mkdirSync(EVIDENCE, { recursive: true });
      fs.writeFileSync(join(EVIDENCE, 'baseline-metrics.json'), JSON.stringify(report, null, 1));
      console.log(`\nBaseline metrics written to ${join(EVIDENCE, 'baseline-metrics.json')}`);
    } else {
      console.log('\nPASS V2-B/C shell and Regia: chrome heights, UX-A3 first block/CTA, 44–48px targets, B1–B5 fixes');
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
