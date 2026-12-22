import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createContext, runInContext } from 'node:vm';
import { messages } from '../app/i18n.mjs';

const source = await readFile(new URL('../app/app.mjs', import.meta.url), 'utf8');

function section(start, end) {
  const from = source.indexOf(start);
  const to = source.indexOf(end, from);
  assert.ok(from >= 0 && to > from, start);
  return source.slice(from, to);
}

const settingsSource = [
  section('const esc =', 'let session ='),
  section('const button =', 'function toast('),
  section('const role =', 'const currentModules ='),
  section('function timeZoneForSite(', 'function operationalDay('),
  section('const formActions =', 'function formError('),
  section('function siteJurisdictionLabel(', 'async function showImportForm()'),
  'showSettingsForm();',
].join('\n');

const user = { name: 'Synthetic <Owner> & "Crew"', email: 'synthetic&owner@example.invalid' };
const roles = [{ site_id: 'other-site', role: 'editor' }, { site_id: 'owner-site', role: 'owner' }];

function renderSettings(language, session, siteId = 'owner-site', jurisdiction = 'IT', site = {}) {
  const labels = messages[language];
  const misses = [];
  let html;
  const context = createContext({
    session, siteId, language, offline: false, prefs: { currency: 'CHF', separators: 'auto' },
    state: { jurisdictions: [
      { code: 'IT', label_it: 'Italia', label_en: 'Italy' },
      { code: 'UK-GB', label_it: 'Gran Bretagna', label_en: 'Great Britain' },
      { code: 'UK-NI', label_it: 'Irlanda del Nord', label_en: 'Northern Ireland' },
    ] },
    currentSite: () => ({ id: siteId, name: 'Synthetic site', jurisdiction, jurisdiction_declared: true,
      content_language: jurisdiction === 'IT' ? 'it' : 'en', time_zone: 'Europe/London', day_cutoff_time: '06:30',
      assistant_enabled: siteId === 'owner-site', assistant_timeout_ms: 15000, certification_reminder_days: 5, ...site }),
    t(key) {
      if (Object.hasOwn(labels, key)) return labels[key];
      misses.push(key);
      return key;
    },
    showModal(title, content) {
      assert.equal(title, labels.settingsTitle);
      html = content;
    },
    // The settings dialog paints the legal notice badges after opening; that
    // probe has its own suite (tests/privacy-notice.test.mjs).
    renderNoticeStates: () => {}, loadNoticeProbe: async () => {},
    contactHref: () => '/privacy?lang=it',
    moduleVisible: () => true,
    legalLinksHtml: () => '<nav class="settings-legal-links"></nav>',
  });
  runInContext(settingsSource, context);
  assert.deepEqual(misses, []);
  return html;
}

function assertPreferences(html) {
  assert.match(html, /<form id="settings-form">/);
  assert.match(html, /<select name="currency">.*<option value="CHF" selected>/);
  assert.match(html, /<select name="separators"><option value="auto" selected>/);
  assert.match(html, /<button type="submit"/);
}

for (const language of ['it', 'en']) {
  const labels = messages[language];

  test(`${language}: Settings starts with the signed-in account and selected-site role`, () => {
    const html = renderSettings(language, { user, roles });
    const account = html.match(/^<section class="account-summary"[^>]*>([\s\S]*?)<\/section>\s*<form id="site-settings-form"/);
    assert.ok(account);
    const summary = account[1];
    for (const value of [labels.accountSection, 'Synthetic &lt;Owner&gt; &amp; &quot;Crew&quot;', 'synthetic&amp;owner@example.invalid',
      labels.accountUserType, labels.responsibleRole_owner, labels.accountCurrentSite]) {
      assert.ok(summary.includes(value), value);
    }
    assert.ok(!summary.includes(user.name));
    assert.ok(!summary.includes(user.email));
    for (const command of ['change-password', 'passkey-security']) {
      const attribute = `data-command="${command}"`;
      assert.ok(summary.includes(attribute));
      assert.equal(html.split(attribute).length - 1, 1, command);
    }
    assertPreferences(html);
    assert.ok(html.includes(labels.siteTimeZone));
    assert.match(html, /name="time_zone"[^>]*value="Europe\/London"/);
    assert.match(html, /name="day_cutoff_time"[^>]*value="06:30"/);
    assert.ok(html.includes(labels.aiTimeoutSetting));
    assert.match(html, /name="enabled" role="switch" checked/);
    assert.match(html, /name="timeout_ms" min="5000" max="60000" step="1" value="15000"/);
  });

  test(`${language}: Settings gives an editor the assistant state`, () => {
    const html = renderSettings(language, { user, roles }, 'other-site');
    assert.ok(html.includes(`<p>${labels.aiDisabled}</p>`));
    assert.doesNotMatch(html, /id="site-assistant-form"|name="timeout_ms"/);
  });

  test(`${language}: Settings shows a fallback when the user has no role at the selected site`, () => {
    const html = renderSettings(language, { user, roles }, 'unassigned-site');
    assert.match(html, /class="account-summary"/);
    assert.ok(html.includes(labels.accountNoRole));
    assert.doesNotMatch(html, /id="site-settings-form"/);
  });

  test(`${language}: Settings shows only preferences without a session`, () => {
    const html = renderSettings(language, null);
    // Without a session the dialog opens on the public legal section; the only
    // remaining interactive controls are the preferences.
    assert.ok(html.includes('<form id="settings-form">'));
    assert.match(html, /class="privacy-data"/);
    assert.doesNotMatch(html, /account-summary|data-command="(?:change-password|passkey-security)"/);
    assertPreferences(html);
  });
}

test('English site settings retain Italian jurisdiction and content language', () => {
  const html = renderSettings('en', { user, roles });
  assert.match(html, /<option value="IT" selected>Italy<\/option>/);
  assert.match(html, /<option value="it" selected>Italiano<\/option>/);
  assert.match(html, /name="time_zone"[^>]*value="Europe\/London"/);
});

test('Italian site settings retain each distinct UK jurisdiction and English content language', () => {
  for (const [code, label] of [['UK-GB', 'Gran Bretagna'], ['UK-NI', 'Irlanda del Nord']]) {
    const html = renderSettings('it', { user, roles }, 'owner-site', code);
    assert.ok(html.includes(`<option value="${code}" selected>${label}</option>`));
    assert.match(html, /<option value="en" selected>English<\/option>/);
  }
});

test('service worker activates the settings update without waiting for old tabs', async () => {
  const worker = await readFile(new URL('../app/sw.js', import.meta.url), 'utf8');
  const version = Number(/const VERSION = 'siteassistant-v15-(\d+)'/.exec(worker)?.[1]);
  assert.ok(version >= 45);
  assert.match(worker, /self\.skipWaiting\(\)/);
});

const reminderSource = section('// The owner edits the window as a whole number of days', 'function showSettingsForm(');

function reminderPayload() {
  const context = createContext({});
  runInContext(reminderSource, context);
  return runInContext('({ siteReminderDays, siteSettingsPayload })', context);
}

for (const language of ['it', 'en']) {
  test(`${language}: the owner edits the certification reminder window`, () => {
    const labels = messages[language];
    const html = renderSettings(language, { user, roles });
    const input = html.match(/<input type="number" name="certification_reminder_days"[^>]*>/)?.[0];
    assert.ok(input, 'reminder days input');
    for (const attribute of ['min="0"', 'max="365"', 'step="1"', 'required', 'value="5"']) {
      assert.ok(input.includes(attribute), attribute);
    }
    assert.ok(html.includes(labels.siteReminderDays));
    assert.ok(html.includes(labels.siteReminderDaysHint));
    assert.match(html, /<form id="site-settings-form"[\s\S]*name="certification_reminder_days"/);
  });
}

test('the reminder field mirrors the site value, including the zero that disables alerts', () => {
  const html = renderSettings('it', { user, roles }, 'owner-site', 'IT', { certification_reminder_days: 0 });
  assert.match(html, /name="certification_reminder_days"[^>]*value="0"/);
  assert.match(renderSettings('en', { user, roles }), /name="certification_reminder_days"[^>]*value="5"/);
});

test('the site settings submit sends the reminder window as a number', () => {
  const { siteReminderDays, siteSettingsPayload } = reminderPayload();
  const payload = siteSettingsPayload({ jurisdiction: 'IT', content_language: 'it', time_zone: 'Europe/Rome',
    day_cutoff_time: '06:00', certification_reminder_days: '0' });
  assert.deepEqual({ ...payload }, { jurisdiction: 'IT', content_language: 'it', time_zone: 'Europe/Rome',
    day_cutoff_time: '06:00', certification_reminder_days: 0 });
  assert.equal(typeof payload.certification_reminder_days, 'number');
  assert.equal(siteSettingsPayload({ time_zone: 'UTC', day_cutoff_time: '06:00', certification_reminder_days: 365 })
    .certification_reminder_days, 365);
  assert.equal(siteSettingsPayload({ content_language: '', time_zone: 'UTC', day_cutoff_time: '06:00',
    certification_reminder_days: '30' }).content_language, null);
  assert.equal('jurisdiction' in siteSettingsPayload({ time_zone: 'UTC', day_cutoff_time: '06:00',
    certification_reminder_days: '5' }), false);
  // The form branch uses the payload builder, so the parsed number reaches updateSite.
  assert.match(source, /api\.updateSite\(selectedSite, siteSettingsPayload\(data\)\)/);
});

test('a reminder window outside 0-365 is rejected with a localised message', () => {
  const { siteReminderDays } = reminderPayload();
  for (const value of ['-1', '366', '1.5', '', ' ', 'abc', null, undefined, '365.1']) {
    assert.throws(() => siteReminderDays(value), /siteReminderDaysInvalid/, String(value));
  }
  for (const value of ['0', '5', '365', 0, 5, 365]) assert.equal(typeof siteReminderDays(value), 'number');
  for (const language of ['it', 'en']) {
    const message = messages[language].siteReminderDaysInvalid;
    assert.equal(typeof message, 'string');
    assert.ok(message.length > 0);
  }
  assert.notEqual(messages.it.siteReminderDaysInvalid, messages.en.siteReminderDaysInvalid);
});
