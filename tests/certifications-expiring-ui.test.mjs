import test from 'node:test';
import assert from 'node:assert/strict';
import { createApi } from '../app/api.mjs';
import { messages } from '../app/i18n.mjs';
import { EXPIRING_PANEL_LIMIT, expiringPanelState, sortExpiringRows } from '../app/certifications-expiring-ui.mjs';

const row = (id, daysLeft, name) => ({ id, name, daysLeft });

test('sortExpiringRows orders by days left, then name, then id, without touching the input', () => {
  const rows = Object.freeze([
    Object.freeze(row('c', 4, 'Visita')),
    Object.freeze(row('b', 1, 'Corso')),
    Object.freeze(row('z', 4, 'Abilitazione')),
    Object.freeze(row('a', 4, 'Abilitazione')),
  ]);
  const sorted = sortExpiringRows(rows);
  assert.deepEqual(sorted.map(item => item.id), ['b', 'a', 'z', 'c']);
  assert.deepEqual(rows.map(item => item.id), ['c', 'b', 'z', 'a']);
  assert.notEqual(sorted, rows);
});

test('sortExpiringRows keeps rows without a numeric countdown last', () => {
  const sorted = sortExpiringRows([{ id: 'none', name: 'Senza giorni' }, row('due', 2, 'B'), row('one', 1, 'A')]);
  assert.deepEqual(sorted.map(item => item.id), ['one', 'due', 'none']);
});

test('expiringPanelState hides the panel when there is nothing to show', () => {
  assert.deepEqual(expiringPanelState(undefined), { visible: false, rows: [], hiddenCount: 0, nearestDaysLeft: null });
  assert.deepEqual(expiringPanelState(null), { visible: false, rows: [], hiddenCount: 0, nearestDaysLeft: null });
  assert.equal(expiringPanelState([]).visible, false);
  assert.equal(expiringPanelState('not-a-list').visible, false);
});

test('expiringPanelState discards rows without a numeric days left', () => {
  const state = expiringPanelState([row('three', 3, 'C'), { id: 'bad', name: 'Senza giorni' }, { id: 'text', name: 'Testo', daysLeft: '2' }]);
  assert.equal(state.visible, true);
  assert.deepEqual(state.rows.map(item => item.id), ['three']);
  assert.equal(state.hiddenCount, 0);
  assert.equal(state.nearestDaysLeft, 3);
});

test('expiringPanelState caps the panel and counts the hidden rows', () => {
  const rows = Array.from({ length: EXPIRING_PANEL_LIMIT + 3 }, (_, index) => row(`id-${index}`, EXPIRING_PANEL_LIMIT + 3 - index, `Cert ${index}`));
  const before = rows.map(item => item.id);
  const state = expiringPanelState(rows);
  assert.equal(state.visible, true);
  assert.equal(state.rows.length, EXPIRING_PANEL_LIMIT);
  assert.equal(state.hiddenCount, 3);
  assert.equal(state.nearestDaysLeft, 1);
  assert.deepEqual(rows.map(item => item.id), before);
  assert.equal(expiringPanelState(rows, { limit: 2 }).hiddenCount, EXPIRING_PANEL_LIMIT + 1);
  assert.equal(expiringPanelState(rows, { limit: 2 }).nearestDaysLeft, 1);
  assert.equal(expiringPanelState(rows.slice(0, 1), { limit: 0 }).rows.length, 0);
});

test('client reads the expiring endpoint with a GET on the site filter and maps days_left', async () => {
  const calls = [];
  const api = createApi({ baseUrl: 'https://api.example.invalid', fetchImpl: async (url, options) => {
    calls.push({ url, options });
    return Response.json([{ id: 'row', site_id: 'SITE', employee_id: 'emp', name: 'Corso', expires_on: '2026-12-09', status: 'expiring', days_left: 5 }]);
  } });
  const [certification] = await api.expiringCertifications({ siteId: 'SITE' });
  assert.equal(calls.length, 1);
  const requested = new URL(calls[0].url);
  assert.equal(requested.pathname, '/api/certifications/expiring');
  assert.equal(requested.searchParams.get('site_id'), 'SITE');
  assert.equal(requested.searchParams.toString(), 'site_id=SITE');
  assert.equal(calls[0].options.method, undefined);
  assert.equal(calls[0].options.credentials, 'include');
  assert.deepEqual(certification, { id: 'row', siteId: 'SITE', employeeId: 'emp', name: 'Corso', expiresOn: '2026-12-09', status: 'expiring', daysLeft: 5 });
});

test('client sends no query string when the site filter is empty', async () => {
  let requested;
  const api = createApi({ baseUrl: 'https://api.example.invalid', fetchImpl: async url => {
    requested = url;
    return Response.json([]);
  } });
  assert.deepEqual(await api.expiringCertifications({ siteId: '' }), []);
  assert.equal(new URL(requested).pathname, '/api/certifications/expiring');
  assert.equal(new URL(requested).search, '');
});

test('panel strings exist in both languages in the same order', () => {
  const keys = ['certExpiringTitle', 'certExpiringMore', 'certExpiringHint'];
  for (const language of ['it', 'en']) {
    assert.deepEqual(Object.keys(messages[language]).filter(key => /^certExpiring[A-Z]/.test(key)), keys);
    for (const key of keys) assert.equal(typeof messages[language][key], 'string');
  }
  assert.notEqual(messages.it.certExpiringTitle, messages.en.certExpiringTitle);
  assert.ok(messages.it.certExpiringMore.includes('{count}'));
  assert.ok(messages.en.certExpiringMore.includes('{count}'));
});
