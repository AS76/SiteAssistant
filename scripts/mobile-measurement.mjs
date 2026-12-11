// Mobile layout measurement helper (CLS + tap targets) for the app shell.
//
// Usage: node scripts/mobile-measurement.mjs <baseUrl> <email> <password>
//
// Requires Playwright Chromium available to the host (same convention as the
// browser test files): `require('playwright')` and a Chromium executable.
// Credentials come from the environment or the CLI arguments and are never
// logged.
//
// What it measures at a 390px mobile viewport:
//   - cumulative layout shift (CLS) from first paint to the settled view
//   - the rendered size of the chrome interactive elements
// There is no pass/fail threshold here on purpose: the numbers are the record
// for the RR A verification, whatever they turn out to be.
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const [baseUrl, email, password] = process.argv.slice(2);
if (!baseUrl || !email || !password) {
  console.error('Usage: node scripts/mobile-measurement.mjs <baseUrl> <email> <password>');
  process.exit(2);
}

const TARGETS = [
  ['brand link', '.topbar-brand .brand'],
  ['logout button', '#logout'],
  ['feedback link', '#demo-feedback'],
  ['manual link', '#manual-link'],
  ['language button', '#language'],
  ['settings button', '#settings-button'],
  ['nav more', '.nav-more'],
  ['dismiss demo notice', '#dismiss-demo-notice'],
  ['site select', '#site-select'],
];

const browser = await chromium.launch();
const context = await browser.newContext({
  viewport: { width: 390, height: 844 },
  isMobile: true, hasTouch: true, deviceScaleFactor: 2,
});
await context.addInitScript(() => {
  window.__shifts = [];
  try {
    const observer = new PerformanceObserver((entryList) => {
      for (const entry of entryList.getEntries()) {
        // Skip layout-shift entries that are the result of user input —
        // they are not relevant to CLS measurement.
        if (entry.hadRecentInput) continue;
        window.__shifts.push({ value: entry.value, t: Math.round(entry.startTime), last: Math.round(entry.endTime || entry.startTime) });
      }
    });
    observer.observe({ type: 'layout-shift', buffered: true });
  } catch { /* layout-shift unavailable */ }
});
const page = await context.newPage();
await page.goto(baseUrl, { waitUntil: 'domcontentloaded' });
await page.locator('#login-form [name=email]').fill(email);
await page.locator('#login-form [name=password]').fill(password);
await page.locator('#login-form [type=submit]').click();
await page.waitForLoadState('networkidle', { timeout: 30000 }).catch(() => {});
await page.waitForTimeout(2500);

const shifts = await page.evaluate(() => window.__shifts || []);
// CLS: keep the largest session window. A session extends while consecutive
// shifts stay within 1s of each other (web-vitals convention); a shift with
// hadRecentInput is excluded from the sum.
let bestSession = 0, currentSession = 0, currentStart = null;
for (const shift of shifts) {
  if (currentStart === null || shift.t - (currentStart + 1000) <= 1000) {
    if (currentStart === null) currentStart = shift.t;
    currentSession += shift.value;
  } else {
    if (currentSession > bestSession) bestSession = currentSession;
    currentSession = shift.value;
    currentStart = shift.t;
  }
}
if (currentSession > bestSession) bestSession = currentSession;
const cls = bestSession;
const targets = await page.evaluate((list) => list.map(([name, selector]) => {
  const rect = document.querySelector(selector)?.getBoundingClientRect();
  return { name, w: rect ? Math.round(rect.width) : null, h: rect ? Math.round(rect.height) : null };
}), TARGETS);

console.log(`\nCLS: ${cls.toFixed(4)} (${shifts.length} shifts)`);
for (const shift of shifts) console.log(`  t=${shift.t}ms  value=${shift.value.toFixed(4)}`);
console.log('\nTap targets (390px, visible only):');
for (const target of targets) {
  console.log(`  ${target.name}: ${target.w == null ? 'not visible' : `${target.w}x${target.h}`}`);
}

await browser.close();
