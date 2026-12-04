import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createContext, runInContext } from 'node:vm';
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

// submitCertification is exercised from the real app.mjs source, not from a copy of its body:
// the slice below is the shipped function, run in a VM where `coreCache` is a real Map and
// `api` is a stub. A test that only grepped the file would not prove the cache is emptied.
const appSource = await readFile(new URL('../app/app.mjs', import.meta.url), 'utf8');
function certificationUi({ certificationWrite = true } = {}) {
  const from = appSource.indexOf('async function submitCertification(');
  const to = appSource.indexOf('function renderHseViewToggle(', from);
  assert.ok(from >= 0 && to > from, 'Expected the submitCertification block in app/app.mjs');
  const calls = [];
  const cache = new Map([
    ['certifications', { data: [{ id: 'cert-1' }] }],
    ['certificationsExpiring', { data: [{ id: 'cert-1', daysLeft: 3 }] }],
    ['employees', { data: [{ id: 'employee-1' }] }],
  ]);
  const context = createContext({
    siteId: 'site-1', session: { user: { id: 'user-1' } }, modalVersion: 4, offline: false,
    navigator: { onLine: true }, certEditingId: 'cert-1',
    permissions: () => ({ certificationWrite }),
    coreCache: new Map([['site-1', cache]]),
    api: {
      createCertification: async input => { calls.push({ method: 'create', input }); },
      updateCertification: async (id, input) => { calls.push({ method: 'update', id, input }); },
      deleteCertification: async id => { calls.push({ method: 'delete', id }); },
    },
    closeModal: () => calls.push({ effect: 'close' }), render: () => calls.push({ effect: 'render' }),
    toast: key => calls.push({ effect: 'toast', key }), t: key => key,
  });
  runInContext(appSource.slice(from, to), context);
  const ui = { context, cache, calls, run: code => runInContext(code, context) };
  ui.submit = (formId, recordId) => {
    context.form = { id: formId, dataset: { id: recordId } };
    context.data = { employeeId: 'employee-1', category: 'qualification', name: 'Synthetic course', issuer: '',
      issuedOn: '2026-01-10', expiresOn: '2026-12-09', outcome: '', notes: '' };
    return ui.run('submitCertification(form, data)');
  };
  return ui;
}

test('create, update and delete invalidate the certification list and the expiring panel', async () => {
  for (const [formId, recordId, method] of [['cert-form', '', 'create'], ['cert-form', 'cert-1', 'update'], ['cert-delete-form', 'cert-1', 'delete']]) {
    const ui = certificationUi();
    assert.equal(ui.cache.has('certifications'), true);
    assert.equal(ui.cache.has('certificationsExpiring'), true);
    await ui.submit(formId, recordId);
    assert.equal(ui.calls.filter(call => call.method).length, 1, method);
    assert.equal(ui.calls.find(call => call.method).method, method);
    assert.equal(ui.cache.has('certifications'), false, `${method}: list cache must be dropped`);
    assert.equal(ui.cache.has('certificationsExpiring'), false, `${method}: expiring cache must be dropped`);
    assert.equal(ui.cache.has('employees'), true, `${method}: unrelated resources stay cached`);
    assert.deepEqual(ui.calls.filter(call => call.effect).map(call => call.effect), ['close', 'render', 'toast']);
  }
});

test('the certification mutation keeps its guards around the cache invalidation', async () => {
  const offline = certificationUi();
  offline.context.offline = true;
  await assert.rejects(() => offline.submit('cert-form', ''), /coreOnlineOnly/);
  assert.equal(offline.calls.length, 0);
  assert.equal(offline.cache.has('certificationsExpiring'), true);

  const denied = certificationUi({ certificationWrite: false });
  await assert.rejects(() => denied.submit('cert-form', ''), /forbidden/);
  assert.equal(denied.calls.length, 0);
  assert.equal(denied.cache.has('certifications'), true);
  assert.equal(denied.cache.has('certificationsExpiring'), true);

  // The user signed out while the write was in flight: nothing is invalidated or rendered.
  const signedOut = certificationUi();
  signedOut.context.api.createCertification = async () => { signedOut.context.session = { user: { id: 'user-2' } }; };
  await signedOut.submit('cert-form', '');
  assert.deepEqual(signedOut.calls, []);
  assert.equal(signedOut.cache.has('certifications'), true);
  assert.equal(signedOut.cache.has('certificationsExpiring'), true);

  // The site changed while the write was in flight: the old site cache is still invalidated
  // (both keys, before the site guard) but the current view is left alone.
  const switched = certificationUi();
  switched.context.api.createCertification = async () => { switched.context.siteId = 'site-2'; };
  await switched.submit('cert-form', '');
  assert.deepEqual(switched.calls, []);
  assert.equal(switched.cache.has('certifications'), false);
  assert.equal(switched.cache.has('certificationsExpiring'), false);
});
