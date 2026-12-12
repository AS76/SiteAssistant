import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createContext, runInContext } from 'node:vm';
import { messages } from '../app/i18n.mjs';

const [source, shell] = await Promise.all([
  readFile(new URL('../app/app.mjs', import.meta.url), 'utf8'),
  readFile(new URL('../app/index.html', import.meta.url), 'utf8'),
]);

test('the pre-hero notices are gone; the authenticated shell shows a compact Demo pill', () => {
  // No banner above the hero and no second pre-hero language legend.
  assert.doesNotMatch(shell, /id="demo-banner"|id="dismiss-demo-notice"|id="login-demo-language"/);
  assert.doesNotMatch(source, /demoLanguageLegend|dismissDemoNotice|initDemoNotice|renderDemoNotice/);
  // The compact pill lives in the topbar and opens the complete dialog.
  assert.match(shell, /<button id="demo-pill"[^>]*data-command="open-demo-info"[^>]*aria-haspopup="dialog"/);
  // The password-change banner stays reachable on the same anchor the shell expects.
  assert.match(shell, /<section id="password-banner" class="demo-banner" hidden>/);
  // The pill is only revealed for an authenticated session.
  assert.match(source, /demoPill\.hidden = !accountReady/);
});

test('the demo pill opens the complete Demo dialog (notes, language, GitHub feedback)', async () => {
  for (const language of ['it', 'en']) {
    const start = source.indexOf('function showDemoInfo()');
    const end = source.indexOf('// The legal pages', start);
    assert.ok(start >= 0 && end > start);
    const dialogSource = source.slice(start, end);
    const labels = messages[language];
    const context = createContext({
      language,
      t: key => labels[key],
      esc: String,
      showModal(title, content) { context.panel = { title, content }; },
    });
    runInContext(dialogSource, context);
    runInContext('showDemoInfo()', context);
    const { title, content } = context.panel;
    assert.equal(title, labels.demoInfoTitle);
    // Every legal note from the old banner survives in the dialog, plus the
    // bilingual demo-language sentence and the feedback link.
    for (const key of ['demoInfoEnvironment', 'demoInfoService', 'demoInfoAssistant', 'demoInfoReset', 'demoInfoRetention', 'demoLanguageNote']) {
      assert.ok(content.includes(`<p>${labels[key]}</p>`), key);
    }
    const limitKeys = ['demoInfoLogistics', 'demoInfoCountryModules', 'demoInfoQualityAcceptance', 'demoInfoLocationHierarchy'];
    assert.deepEqual([...content.matchAll(/<li>(.*?)<\/li>/g)].map(match => match[1]), limitKeys.map(key => labels[key]));
    assert.ok(content.includes('https://github.com/AS76/SiteAssistant/issues'));
    assert.ok(content.includes(`<h3>${labels.demoInfoLimits}</h3>`));
  }
});

test('the demo dialog strings exist in both languages and IT/EN key parity holds', () => {
  const keys = [
    'demoInfoTitle', 'demoInfoEnvironment', 'demoInfoService', 'demoInfoAssistant', 'demoInfoReset', 'demoInfoRetention',
    'demoLanguageLabel', 'demoLanguageNote', 'demoNoticeFeedback', 'demoInfoLimits',
    'demoInfoLogistics', 'demoInfoCountryModules', 'demoInfoQualityAcceptance', 'demoInfoLocationHierarchy',
  ].sort();
  for (const key of keys) assert.equal(typeof messages.it[key], 'string', `it: ${key}`);
  for (const key of keys) assert.equal(typeof messages.en[key], 'string', `en: ${key}`);
  assert.deepEqual(Object.keys(messages.it).sort(), Object.keys(messages.en).sort());
});

test('the GitHub feedback link travels with the dialog foot', () => {
  assert.match(source, /demoNoticeFeedback/);
});
