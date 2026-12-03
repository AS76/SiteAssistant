import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createContext, runInContext, runInNewContext } from 'node:vm';
import { messages } from '../app/i18n.mjs';

// P1.6: the assistant panel carries a short notice stating what is sent, to whom, and what must
// not be typed. The wording must not promise anonymisation and must not name a provider.

const [source, styles] = await Promise.all([
  readFile(new URL('../app/app.mjs', import.meta.url), 'utf8'),
  readFile(new URL('../app/styles.css', import.meta.url), 'utf8'),
]);
const start = source.indexOf('const AI_NOTICE_KEYS');
const end = source.indexOf('function renderAssistant()', start);
assert.ok(start >= 0 && end > start, 'Expected the assistant notice block in app/app.mjs');
const noticeSource = source.slice(start, end);

const escapeHtml = value => String(value).replace(/[&<>"']/g,
  char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);

function noticeUi(language = 'it') {
  const created = [];
  const nodes = new Map([['#ai-form', { before(node) { nodes.set(`#${node.id}`, node); } }]]);
  const context = createContext({
    language,
    $: selector => nodes.get(selector),
    t: key => messages[context.language][key],
    esc: escapeHtml,
    document: {
      createElement() {
        const node = {
          id: '', className: '', attributes: {}, innerHTML: '',
          setAttribute(name, value) { this.attributes[name] = value; },
        };
        created.push(node);
        return node;
      },
    },
  });
  runInContext(`${noticeSource}\nrenderAssistantNotice();`, context);
  return { context, nodes, created, notice: nodes.get('#ai-notice') };
}

test('the notice keys are translated in Italian and English', () => {
  const literal = noticeSource.match(/const AI_NOTICE_KEYS = (\[[\s\S]*?\])/)?.[1];
  assert.ok(literal, 'Expected an AI_NOTICE_KEYS array literal');
  const keys = runInNewContext(literal);
  assert.ok(keys.length >= 2 && keys.length <= 4, 'The notice must stay short');
  for (const key of [...keys, 'aiNoticeLabel']) {
    assert.equal(typeof key, 'string');
    assert.ok(Object.hasOwn(messages.it, key), `Missing Italian translation for ${key}`);
    assert.ok(Object.hasOwn(messages.en, key), `Missing English translation for ${key}`);
    assert.ok(messages.it[key].trim().length > 0 && messages.en[key].trim().length > 0);
  }
});

test('the notice is created once, before the input, inside the assistant panel', () => {
  const { context, nodes, created, notice } = noticeUi();
  assert.equal(notice.id, 'ai-notice');
  assert.equal(notice.className, 'ai-notice');
  assert.equal(notice.attributes['aria-label'], messages.it.aiNoticeLabel);
  runInContext('renderAssistantNotice();', context);
  assert.equal(created.length, 1, 'A second render must reuse the existing element');
  assert.equal(nodes.size, 2, 'The panel keeps one notice plus the form');
});

for (const language of ['it', 'en']) {
  test(`the notice states what is sent, to whom, and what not to enter (${language})`, () => {
    const { notice } = noticeUi(language);
    const paragraphs = [...notice.innerHTML.matchAll(/<p>([\s\S]*?)<\/p>/g)].map(match => match[1]);
    assert.equal(paragraphs.length, 3);
    assert.deepEqual(paragraphs, ['aiNoticeSent', 'aiNoticeRecipient', 'aiNoticeAvoid']
      .map(key => escapeHtml(messages[language][key])));
    const text = paragraphs.join(' ').toLowerCase();
    assert.match(text, language === 'it' ? /filtrati dal server/ : /filtered by the server/);
    assert.match(text, language === 'it' ? /provider ai configurato/ : /ai provider configured/);
    assert.match(text, language === 'it' ? /non inserire/ : /do not enter/);
    const sensitive = language === 'it'
      ? ['nomi', 'sanitari', 'documenti personali', 'credenziali']
      : ['names', 'health', 'personal documents', 'credentials'];
    for (const word of sensitive) {
      assert.ok(text.includes(word), `Expected the notice to warn about ${word}`);
    }
  });
}

test('the notice names no provider and promises no anonymisation', () => {
  for (const language of ['it', 'en']) {
    const text = ['aiNoticeLabel', 'aiNoticeSent', 'aiNoticeRecipient', 'aiNoticeAvoid']
      .map(key => messages[language][key]).join(' ');
    assert.doesNotMatch(text, /deepseek|openai|anthropic|google|mistral|azure/i);
    assert.doesNotMatch(text, /anonim|anonymi[sz]/i);
  }
});

test('the assistant panel renders the notice and the stylesheet keeps it readable', () => {
  assert.match(source, /function renderAssistant\(\) \{[\s\S]{0,200}renderAssistantNotice\(\);/);
  assert.match(styles, /\.ai-notice\{[^}]*font-size:1[12](\.5)?px/);
  assert.match(styles, /\.ai-notice p\{[^}]*overflow-wrap:anywhere/);
  assert.match(styles, /\.ai-notice\{[^}]*background:var\(--paper\)/);
});
