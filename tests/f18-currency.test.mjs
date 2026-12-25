// F-18 — an amount that does not declare a currency is shown as a plain number.
//
// Claims and settlements carry no currency in the source data, so the symbol used to come
// from the browser preference: a presentation choice shown as if it were data. These tests
// pin the neutral format, the amounts that do declare a currency (the assistant cost) and
// the visible text of the impacts view.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createContext, runInContext } from 'node:vm';
import { formatDisplayNumber, filterSortRecords, impactTotals, IMPACT_STATUSES, IMPACT_RESULTS } from '../app/domain.mjs';
import { messages } from '../app/i18n.mjs';

const source = await readFile(new URL('../app/app.mjs', import.meta.url), 'utf8');
function section(start, end) {
  const from = source.indexOf(start), to = source.indexOf(end, from);
  assert.ok(from >= 0 && to > from, start);
  return source.slice(from, to);
}
const moneySource = section('const money =', 'let offlineScope');
const renderImpactsSource = section('function renderImpacts()', 'function coreFields(');

// A symbol or a currency code in visible text: none of these may appear on an amount
// whose record does not declare a currency.
const CURRENCY = /[€$£]|EUR|USD|GBP|CHF/;

// The money() helper as the application runs it, with the real formatter behind it.
function money(language, prefs = {}) {
  const context = createContext({
    t: key => key, esc: value => String(value), language, formatDisplayNumber,
    prefs: { currency: 'EUR', separators: 'auto', ...prefs },
  });
  return runInContext(`${moneySource}\nmoney;`, context);
}

test('a money amount without a currency is a plain decimal number with two decimals', () => {
  for (const [language, decimal, group] of [['it', ',', '.'], ['en', '.', ',']]) {
    const expected = [`2${group}400${decimal}00`, `3${decimal}00`, `-1${group}234${decimal}50`, `0${decimal}05`];
    // No currency option, an explicit null and an explicit undefined all mean "not declared".
    for (const currency of [undefined, null]) {
      assert.deepEqual([2400, 3, -1234.5, 0.05].map(value => formatDisplayNumber(value, { kind: 'money', language, currency })), expected);
      for (const text of expected) assert.doesNotMatch(text, CURRENCY, text);
    }
    assert.equal(formatDisplayNumber(2400, { kind: 'money', language }), expected[0]);
    assert.equal(formatDisplayNumber('2400.5', { kind: 'money', language }), `2${group}400${decimal}50`);
    for (const value of [null, undefined, '']) assert.equal(formatDisplayNumber(value, { kind: 'money', language }), '—');
  }
});

test('a declared currency code keeps the currency format', () => {
  for (const [language, decimal, group] of [['it', ',', '.'], ['en', '.', ',']]) {
    assert.ok(formatDisplayNumber(2400, { kind: 'money', language, currency: 'EUR' }).includes(`2${group}400${decimal}00`));
    assert.match(formatDisplayNumber(2400, { kind: 'money', language, currency: 'EUR' }), /€/);
    const usd = formatDisplayNumber(2400, { kind: 'money', language, currency: 'USD' });
    assert.match(usd, /USD|\$/);
    assert.ok(usd.includes(`2${group}400${decimal}00`));
    // The assistant cost: explicit USD, code display and truncation, unchanged.
    const cost = formatDisplayNumber(1.5, { kind: 'money', language, currency: 'USD', currencyDisplay: 'code', maximumFractionDigits: 2, roundingMode: 'trunc' });
    assert.match(cost, /USD/);
    assert.ok(cost.includes(`1${decimal}50`));
  }
  assert.match(source, /const usd = \(value, maximumFractionDigits = 2\) => formatDisplayNumber\(value, \{\s*kind: 'money', language, currency: 'USD', currencyDisplay: 'code'/);
});

test('money() never takes a currency from the display preference', () => {
  assert.doesNotMatch(moneySource, /prefs\.currency/);
  for (const language of ['it', 'en']) {
    for (const preference of ['EUR', 'USD', 'GBP', 'CHF', 'invalid']) {
      for (const separators of ['auto', 'it', 'en']) {
        const text = money(language, { currency: preference, separators })(1234.5);
        assert.equal(text, formatDisplayNumber(1234.5, { kind: 'money', language: separators === 'auto' ? language : separators, currency: null }));
        assert.doesNotMatch(text, CURRENCY, `${language}/${preference}/${separators}: ${text}`);
      }
    }
    const format = money(language);
    assert.equal(format(1234.5), formatDisplayNumber(1234.5, { kind: 'money', language, currency: null }));
    assert.equal(format(null), 'coreUnknown');
    assert.equal(format(''), 'coreUnknown');
    // A record that declares a verified currency keeps it.
    assert.equal(format(1234.5, 'USD'), formatDisplayNumber(1234.5, { kind: 'money', language, currency: 'USD' }));
    // An unverified code formats nothing with a symbol: the raw value is shown instead.
    assert.equal(format(1234.5, 'invalid'), '1234.5');
  }
});

test('the impacts view shows neutral amounts and still says the source specifies no currency', () => {
  const rows = [
    { id: 'a', title: 'Claim A', status: 'open', result: null, claimAmount: '1234.50', settlementAmount: null, createdAt: '2026-11-02' },
    { id: 'b', title: 'Claim B', status: 'closed', result: 'settled', claimAmount: '20', settlementAmount: '15.5', createdAt: '2026-11-01' },
  ];
  for (const language of ['it', 'en']) {
    for (const preference of ['EUR', 'USD']) {
      const context = createContext({
        language, t: key => messages[language][key] ?? key, esc: value => String(value), formatDisplayNumber, filterSortRecords, impactTotals, IMPACT_STATUSES, IMPACT_RESULTS,
        prefs: { currency: preference, separators: 'auto' },
        coreData: name => name === 'impacts' ? rows : [],
        coreFilters: { impacts: { status: '', result: '' } },
        coreSelect: () => '', coreDetailButton: () => '', coreStatus: () => '', impactLabel: status => status,
        coreValue: value => value ?? '—', empty: () => '',
        coreTable: (_columns, cells) => cells.map(cell => cell.join(' · ')).join('\n'),
      });
      runInContext(`${moneySource}\n${renderImpactsSource}`, context);
      const html = runInContext('renderImpacts()', context);
      assert.doesNotMatch(html, CURRENCY, `${language}/${preference}`);
      const decimal = language === 'it' ? ',' : '.', group = language === 'it' ? '.' : ',';
      for (const amount of [`1${group}234${decimal}50`, `20${decimal}00`, `15${decimal}50`, `1${group}254${decimal}50`]) assert.ok(html.includes(amount), `${language}: ${amount}`);
      assert.ok(html.includes(messages[language].coreAmountsHint), `${language}: the hint stays visible`);
    }
  }
});
