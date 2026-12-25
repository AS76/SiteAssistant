import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createContext, runInContext } from 'node:vm';

import { messages } from '../app/i18n.mjs';
import { createApi, punchItemFromApi, punchPayload } from '../app/api.mjs';
import { initialView, navHubs, visibleModules } from '../app/domain.mjs';
import { NAV_ITEMS, navLabel, renderMoreMenu } from '../app/navigation.mjs';
import {
  normalizePunchItem, PUNCH_LIST_LIMIT, punchActions, punchCanVerify, punchCanWrite,
  punchCreateFormMarkup, punchDetailMarkup, punchEditFormMarkup, punchEditPayload, punchErrorMessage,
  punchEventKey, punchFiltersMarkup, punchIsReadOnly, punchListMarkup, punchMessageKeys, punchRow,
  punchSeverityKey, punchStatusKey,
} from '../app/punch-list-ui.mjs';

const moduleSource = await readFile(new URL('../app/punch-list-ui.mjs', import.meta.url), 'utf8');
const appSource = await readFile(new URL('../app/app.mjs', import.meta.url), 'utf8');
const swSource = await readFile(new URL('../app/sw.js', import.meta.url), 'utf8');
const cssSource = await readFile(new URL('../app/styles.css', import.meta.url), 'utf8');
const browserC03 = await readFile(new URL('./browser-c03.cjs', import.meta.url), 'utf8');
const browserQuality = await readFile(new URL('./browser-quality.cjs', import.meta.url), 'utf8');

const t = key => messages.it[key] ?? key;
const esc = value => String(value ?? '').replace(/[&<>"']/g,
  character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);
const context = (role = 'owner', extra = {}) => ({
  role, userId: 'user-other', offline: false, t, esc, language: 'it',
  members: [{ user_id: 'user-creator', name: 'Synthetic Creator' },
    { user_id: 'user-resolver', name: 'Synthetic Resolver' },
    { user_id: 'user-verifier', name: 'Synthetic Verifier' }],
  places: [{ id: 'place-1', name: 'Synthetic place', code: 'PL-01' }],
  assets: [{ id: 'asset-1', tag: 'TAG-01', name: 'Synthetic pump' }],
  teams: [{ id: 'team-1', name: 'Synthetic Team' }],
  companies: [{ id: 'company-1', name: 'Synthetic Company' }],
  registryVisible: true,
  filters: { status: '', severity: '', area: '' },
  ...extra,
});
const punch = (extra = {}) => ({
  id: 'punch-1', siteId: 'site-1', placeId: 'place-1', assetId: null,
  areaKey: 'place:place-1', title: 'Synthetic punch item',
  description: 'Synthetic punch description', severity: 'major',
  responsibleTeamId: 'team-1', responsibleCompanyId: null,
  requestedAt: '2026-02-01T08:00:00.000Z', status: 'open', version: 1,
  resolutionNote: null, resolvedBy: null, resolvedAt: null,
  verifiedBy: null, verifiedAt: null, closedBy: null, closedAt: null,
  rejectedBy: null, rejectedAt: null, rejectionNote: null,
  createdBy: 'user-creator', createdAt: '2026-02-01T08:00:00.000Z',
  updatedAt: '2026-02-01T08:00:00.000Z',
  events: [{ id: 'ev-1', itemId: 'punch-1', event: 'created', actorId: 'user-creator',
    at: '2026-02-01T08:00:00.000Z', note: null, version: 1 }],
  ...extra,
});

test('every punch i18n key exists in both languages and is translated', () => {
  assert.ok(punchMessageKeys.length > 100);
  for (const key of punchMessageKeys) {
    for (const language of ['it', 'en']) {
      assert.equal(typeof messages[language][key], 'string', `${language}: ${key}`);
      assert.ok(messages[language][key].trim().length > 0, `${language} empty: ${key}`);
    }
    assert.notEqual(messages.it[key], messages.en[key], `untranslated: ${key}`);
  }
  assert.equal(messages.it.punch, 'Elenco pendenze (Punch list)');
  assert.equal(messages.en.punch, 'Punch list');
  assert.equal(NAV_ITEMS.includes('punch'), true);
  assert.equal(navLabel('punch'), 'punch');
  assert.equal(initialView({ width: 1280, hash: '#punch' }), 'punch');
  const assurance = navHubs({ quality: true }).find(hub => hub.id === 'assurance').items;
  assert.deepEqual(assurance.slice(0, 4), ['itp', 'wirs', 'quality', 'punch']);
  assert.deepEqual(visibleModules(['punch'], { quality: true }), ['punch']);
  assert.deepEqual(visibleModules(['punch'], {}), []);
});

test('the punch normalization and API mapper accept camelCase and snake_case', () => {
  const normalized = normalizePunchItem({
    id: 'punch-1', site_id: 'site-1', place_id: 'place-1', asset_id: null,
    area_key: 'place:place-1', title: 'Synthetic', description: 'Description',
    severity: 'blocking', responsible_team_id: 'team-1', responsible_company_id: null,
    requested_at: '2026-02-01T08:00:00.000Z', status: 'resolved', version: '3',
    resolution_note: 'Fixed', resolved_by: 'user-resolver',
    resolved_at: '2026-02-02T08:00:00.000Z', verified_by: null, verified_at: null,
    closed_by: null, closed_at: null, rejected_by: null, rejected_at: null,
    rejection_note: null, created_by: 'user-creator',
    created_at: '2026-02-01T08:00:00.000Z', updated_at: '2026-02-02T08:00:00.000Z',
    events: [{ id: 'ev-2', item_id: 'punch-1', event: 'resolved', actor_id: 'user-resolver',
      at: '2026-02-02T08:00:00.000Z', note: 'Fixed', version: '2' }],
  });
  assert.equal(normalized.siteId, 'site-1');
  assert.equal(normalized.placeId, 'place-1');
  assert.equal(normalized.responsibleTeamId, 'team-1');
  assert.equal(normalized.requestedAt, '2026-02-01T08:00:00.000Z');
  assert.equal(normalized.resolutionNote, 'Fixed');
  assert.equal(normalized.resolvedBy, 'user-resolver');
  assert.equal(normalized.version, 3);
  assert.equal(normalized.events[0].actorId, 'user-resolver');
  assert.equal(normalized.events[0].itemId, 'punch-1');
  assert.equal(normalized.events[0].version, 2);
  assert.equal(normalizePunchItem(null), null);
  assert.equal(normalizePunchItem({ areaKey: 'asset:asset-1' }).assetId, 'asset-1');

  const mapped = punchItemFromApi({
    id: 'punch-1', site_id: 'site-1', place_id: 'place-1', responsible_team_id: 'team-1',
    events: [{ id: 'ev-1', item_id: 'punch-1', event: 'created', actor_id: 'user-creator',
      at: '2026-02-01T08:00:00.000Z', version: 1 }],
  });
  assert.equal(mapped.siteId, 'site-1');
  assert.equal(mapped.placeId, 'place-1');
  assert.equal(mapped.responsibleTeamId, 'team-1');
  assert.equal(mapped.events[0].actorId, 'user-creator');
  assert.equal(punchItemFromApi(null), null);
});

test('the punch payload keeps omitted fields out and never invents a version', () => {
  assert.deepEqual(punchPayload({ version: 2 }), { version: 2 });
  assert.deepEqual(punchPayload({ responsibleTeamId: null }), { responsible_team_id: null });
  assert.deepEqual(punchPayload({ resolutionNote: 'Fixed' }), { resolution_note: 'Fixed' });
  assert.deepEqual(punchPayload({ siteId: 'site-1', site_id: 'ignored', title: 'Title',
    description: 'Description', severity: 'blocking', placeId: 'place-1', assetId: null,
    responsibleTeamId: 'team-1', responsibleCompanyId: null, event: 'started', note: 'Note' }), {
    site_id: 'site-1', title: 'Title', description: 'Description', severity: 'blocking',
    place_id: 'place-1', asset_id: null, responsible_team_id: 'team-1',
    responsible_company_id: null, event: 'started', note: 'Note',
  });
  assert.equal('version' in punchPayload({ title: 'Title' }), false);
});

test('api client sends the documented punch paths, methods and snake_case bodies', async () => {
  const calls = [];
  const reply = value => ({ status: 200, ok: true, headers: { get: () => null }, json: async () => value });
  const api = createApi({
    baseUrl: 'https://api.example.invalid',
    fetchImpl: async (url, options) => {
      calls.push({ url, options });
      if (options?.method === 'PATCH') {
        return reply({ id: 'punch-1', site_id: 'site-1', version: 3 });
      }
      if (options?.method === 'POST' && url.endsWith('/events')) {
        return reply({ id: 'punch-1', site_id: 'site-1', version: 3, events: [{ id: 'ev-2', event: 'rejected' }] });
      }
      if (options?.method === 'POST') {
        return reply({ id: 'punch-1', site_id: 'site-1', status: 'open', version: 1, events: [] });
      }
      if (url.endsWith('/punch-1')) {
        return reply({ id: 'punch-1', site_id: 'site-1', events: [{ id: 'ev-1', event: 'created' }] });
      }
      return reply([{ id: 'punch-1', site_id: 'site-1', place_id: 'place-1', version: 1 }]);
    },
  });
  const list = await api.listPunchItems('site-1', {
    status: 'open', severity: 'blocking', placeId: 'place-1', responsibleTeamId: 'ignored', limit: 500,
  });
  assert.equal(calls.at(-1).url,
    'https://api.example.invalid/api/quality/punch-items?site_id=site-1&status=open&severity=blocking&place_id=place-1&limit=500');
  assert.equal(calls.at(-1).options.method, undefined);
  assert.equal(list[0].placeId, 'place-1');

  await api.listPunchItems('site-1', { assetId: 'asset-1' });
  assert.equal(calls.at(-1).url,
    'https://api.example.invalid/api/quality/punch-items?site_id=site-1&asset_id=asset-1&limit=500');

  const detail = await api.getPunchItem('punch-1');
  assert.equal(calls.at(-1).url, 'https://api.example.invalid/api/quality/punch-items/punch-1');
  assert.equal(detail.events[0].event, 'created');

  await api.createPunchItem({
    siteId: 'site-1', title: 'Title', description: 'Description', severity: 'major',
    placeId: 'place-1', responsibleTeamId: 'team-1',
  });
  assert.equal(calls.at(-1).url, 'https://api.example.invalid/api/quality/punch-items');
  assert.equal(calls.at(-1).options.method, 'POST');
  assert.deepEqual(JSON.parse(calls.at(-1).options.body), {
    site_id: 'site-1', title: 'Title', description: 'Description', severity: 'major',
    place_id: 'place-1', responsible_team_id: 'team-1',
  });

  const updated = await api.recordPunchItemEvent('punch-1', {
    event: 'rejected', version: 2, note: 'Synthetic reason',
  });
  assert.equal(calls.at(-1).url, 'https://api.example.invalid/api/quality/punch-items/punch-1/events');
  assert.equal(calls.at(-1).options.method, 'POST');
  assert.deepEqual(JSON.parse(calls.at(-1).options.body), {
    event: 'rejected', version: 2, note: 'Synthetic reason',
  });
  assert.equal(updated.events[0].event, 'rejected');

  const patched = await api.updatePunchItem('punch-1', {
    version: 2, title: 'Title', description: 'Description', severity: 'minor',
    responsibleTeamId: null, responsibleCompanyId: 'company-1',
  });
  assert.equal(calls.at(-1).url, 'https://api.example.invalid/api/quality/punch-items/punch-1');
  assert.equal(calls.at(-1).options.method, 'PATCH');
  assert.deepEqual(JSON.parse(calls.at(-1).options.body), {
    version: 2, title: 'Title', description: 'Description', severity: 'minor',
    responsible_team_id: null, responsible_company_id: 'company-1',
  });
  assert.equal(patched.version, 3);
});

test('the list exposes filters, required columns, badges and server-side filter values', () => {
  const filters = punchFiltersMarkup({ status: 'open', severity: 'blocking', area: 'place:place-1' }, context('viewer'));
  assert.match(filters, /data-punch-filter="status"/);
  assert.match(filters, /data-punch-filter="severity"/);
  assert.match(filters, /data-punch-filter="area"/);
  assert.match(filters, /value="open" selected/);
  assert.match(filters, /value="blocking" selected/);
  assert.match(filters, /value="place:place-1" selected/);
  for (const value of ['', 'open', 'in_progress', 'resolved', 'verified', 'closed', 'rejected']) {
    assert.match(filters, new RegExp(`value="${value}"`));
  }
  for (const value of ['blocking', 'major', 'minor']) assert.match(filters, new RegExp(`value="${value}"`));
  assert.match(filters, /<optgroup label="Luogo">/);
  assert.match(filters, /<optgroup label="Asset">/);
  assert.match(filters, /value="asset:asset-1"/);

  const html = punchListMarkup([punch({ status: 'open', severity: 'blocking' })], context('viewer'));
  for (const label of ['Gravità', 'Titolo', 'Stato', 'Area interessata', 'Responsabile', 'Creato il']) {
    assert.match(html, new RegExp(label));
  }
  assert.match(html, /class="quality-table punch-table mobile-card-table"/);
  assert.match(html, /data-label="Gravità"/);
  assert.match(html, /data-command="punch-open" data-id="punch-1"/);
  assert.match(html, /punch-severity-blocking/);
  assert.match(html, /punch-status-open/);
  assert.match(html, /▲/);
  assert.match(html, /Synthetic place · PL-01/);
  assert.match(html, /Synthetic Team/);
  assert.doesNotMatch(html, /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);

  const assetRow = punchListMarkup([punch({
    placeId: null, assetId: 'asset-1', areaKey: 'asset:asset-1',
    responsibleTeamId: null, responsibleCompanyId: 'company-1', severity: 'blocking', status: 'resolved',
  })], context('viewer'));
  assert.match(assetRow, /TAG-01 · Synthetic pump/);
  assert.match(assetRow, /Synthetic Company/);
  assert.match(assetRow, /punch-status-resolved/);
  const unknown = punchRow(punch({ status: 'unheard', severity: 'unheard', placeId: 'missing', responsibleTeamId: 'missing' }), context('viewer'));
  assert.match(unknown, /Stato non riconosciuto/);
  assert.match(unknown, /Gravità non riconosciuta/);
  assert.doesNotMatch(unknown, /missing/);
});

test('list markup escapes hostile values and uses distinct empty states without an empty table', () => {
  const row = punch({
    title: '<img src=x onerror=alert(1)>',
    description: '<script>alert(1)</script>',
  });
  const html = punchListMarkup([row], context('viewer'));
  assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt;/);
  assert.doesNotMatch(html, /<img src=x|<script>/i);

  const empty = punchListMarkup([], context('viewer'));
  assert.match(empty, /Nessuna rimanenza per questo cantiere/);
  assert.match(empty, /un item bloccante aperto blocca rilascio e uso/);
  assert.doesNotMatch(empty, /<table/);

  const filtered = punchListMarkup([], context('viewer', {
    filters: { status: 'rejected', severity: '', area: '' },
  }));
  assert.match(filtered, /Nessuna rimanenza con questi filtri/);
  assert.match(filtered, /data-command="punch-clear-filters"/);
  assert.doesNotMatch(filtered, /<table/);

  assert.equal(PUNCH_LIST_LIMIT, 500);
  const page = Array.from({ length: PUNCH_LIST_LIMIT }, (_, index) => punch({ id: `punch-${index}` }));
  const limited = punchListMarkup(page, context('viewer'));
  assert.match(limited, /al massimo 500 voci/);
  assert.doesNotMatch(limited, /punch-summary/);

  const counts = punchListMarkup([
    punch({ id: 'p-1', status: 'open', severity: 'blocking' }),
    punch({ id: 'p-2', status: 'in_progress', severity: 'major' }),
    punch({ id: 'p-3', status: 'closed', severity: 'minor' }),
  ], context('viewer'));
  assert.match(counts, /Aperti 2/);
  assert.match(counts, /Bloccanti aperti 1/);
  assert.match(counts, /Bloccanti totali 1 · maggiori 1 · minori 0/);
});

test('status, severity and event labels cover server values and unknown values', () => {
  for (const [value, key] of [['open', 'punchStatusOpen'], ['in_progress', 'punchStatusInProgress'],
    ['resolved', 'punchStatusResolved'], ['verified', 'punchStatusVerified'],
    ['closed', 'punchStatusClosed'], ['rejected', 'punchStatusRejected']]) {
    assert.equal(punchStatusKey(value), key);
  }
  assert.equal(punchStatusKey('unheard'), 'punchStatusUnknown');
  for (const [value, key] of [['blocking', 'punchSeverityBlocking'], ['major', 'punchSeverityMajor'],
    ['minor', 'punchSeverityMinor']]) {
    assert.equal(punchSeverityKey(value), key);
  }
  assert.equal(punchSeverityKey('unheard'), 'punchSeverityUnknown');
  for (const value of ['created', 'started', 'resolved', 'verified', 'closed', 'rejected']) {
    assert.equal(punchEventKey(value), `punchEvent${value[0].toUpperCase()}${value.slice(1)}`);
  }
  assert.equal(punchEventKey('verification_failed'), 'punchEventVerificationFailed');
  assert.equal(punchEventKey('unheard'), 'punchEventUnknown');
});

test('detail shows facts, area, responsible, outcome and timeline and escapes hostile text', () => {
  const row = punch({
    title: '<b>Punch title</b>', description: '<script>alert(1)</script>',
    severity: 'blocking', status: 'resolved', version: 4,
    resolutionNote: '<i>Fixed safely</i>', resolvedBy: 'user-resolver',
    resolvedAt: '2026-02-02T08:00:00.000Z',
    events: [{ id: 'ev-2', itemId: 'punch-1', event: 'resolved', actorId: 'user-resolver',
      at: '2026-02-02T08:00:00.000Z', note: '<u>event note</u>', version: 4 }],
  });
  const html = punchDetailMarkup(row, context('demo_user'));
  for (const fragment of ['<b>Punch title</b>', '<script>', '<i>Fixed safely</i>', '<u>event note</u>']) {
    assert.equal(html.includes(fragment), false, fragment);
  }
  assert.match(html, /&lt;b&gt;Punch title&lt;\/b&gt;/);
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.match(html, /&lt;i&gt;Fixed safely&lt;\/i&gt;/);
  assert.match(html, /&lt;u&gt;event note&lt;\/u&gt;/);
  assert.match(html, /Luogo · Synthetic place · PL-01/);
  assert.match(html, /Squadra · Synthetic Team/);
  assert.match(html, /Synthetic Resolver/);
  assert.match(html, /Cronologia/);
  assert.match(html, /Risoluzione registrata/);
  assert.match(html, /quality-timeline/);
  assert.match(html, /Un item bloccante aperto su questa area blocca rilascio e uso/);
  assert.match(html, /Sola lettura/);
  assert.equal(/<form/.test(html), false);

  const major = punchDetailMarkup(punch({ severity: 'major', status: 'open' }), context('viewer'));
  assert.equal(major.includes(t('punchBlockingNotice')), false);
  const closed = punchDetailMarkup(punch({ severity: 'blocking', status: 'closed' }), context('owner'));
  assert.equal(closed.includes(t('punchBlockingNotice')), false);
  assert.equal(/<form/.test(closed), false);
  assert.match(closed, /Sola lettura/);
  const rejected = punchDetailMarkup(punch({ severity: 'blocking', status: 'rejected' }), context('owner'));
  assert.equal(rejected.includes(t('punchBlockingNotice')), false);
  assert.equal(/<form/.test(rejected), false);
  assert.equal(punchIsReadOnly(punch({ status: 'rejected' })), true);
  assert.equal(punchIsReadOnly(punch({ status: 'open' })), false);

  const noEvents = punchDetailMarkup(punch({ events: [] }), context('viewer'));
  assert.match(noEvents, /Nessun evento registrato/);
  const missingArea = punchDetailMarkup(punch({ placeId: null, assetId: null, responsibleTeamId: null, responsibleCompanyId: null }), context('viewer'));
  assert.match(missingArea, /Non disponibile/);
  assert.match(missingArea, /—/);

  const openOwner = punchDetailMarkup(punch({ status: 'open', version: 7 }), context('owner'));
  assert.equal([...openOwner.matchAll(/data-punch-form="event"/g)].length, 3);
  assert.deepEqual([...openOwner.matchAll(/name="event" value="([^"]+)"/g)].map(match => match[1]),
    ['started', 'resolved', 'rejected']);
  assert.match(openOwner, /data-punch-form="edit"/);
  for (const tag of openOwner.match(/<form[^>]*>/g) ?? []) assert.match(tag, /data-version="7"/);
  const resolvedForm = openOwner.slice(openOwner.indexOf('name="event" value="resolved"'));
  assert.match(resolvedForm, /name="note"[^>]*required minlength="3"/);
  const rejectedForm = openOwner.slice(openOwner.indexOf('name="event" value="rejected"'));
  assert.match(rejectedForm, /class="danger"/);

  const resolved = punchDetailMarkup(punch({ status: 'resolved', resolvedBy: 'user-resolver' }), context('owner'));
  assert.deepEqual([...resolved.matchAll(/name="event" value="([^"]+)"/g)].map(match => match[1]),
    ['verified', 'verification_failed']);
  const failedForm = resolved.slice(resolved.indexOf('name="event" value="verification_failed"'));
  assert.match(failedForm, /required minlength="3"/);
  const creator = punch({ createdBy: 'user-other' });
  assert.match(punchDetailMarkup(creator, context('owner')), /data-punch-form="event"/);
  assert.match(punchDetailMarkup(creator, context('owner')), /Avvia/);
  const resolver = punchDetailMarkup(punch({ status: 'resolved', resolvedBy: 'user-other' }), context('owner'));
  assert.equal(/<form/.test(resolver), false);
  assert.match(resolver, /Sola lettura/);
});

test('the action matrix enforces state, role, resolver exclusion and offline', () => {
  const actions = (status, role, extra = {}) => punchActions(punch({ status, ...extra }), {
    role, userId: 'user-other', offline: false,
  });
  assert.deepEqual(actions('open', 'owner'), ['started', 'resolved', 'rejected', 'edit']);
  assert.deepEqual(actions('open', 'editor'), ['started', 'resolved', 'rejected', 'edit']);
  assert.deepEqual(actions('open', 'site_manager'), ['started', 'resolved', 'rejected', 'edit']);
  assert.deepEqual(actions('in_progress', 'owner'), ['resolved', 'rejected']);
  assert.deepEqual(actions('resolved', 'owner'), ['verified', 'verification_failed']);
  assert.deepEqual(actions('verified', 'owner'), ['closed']);
  for (const status of ['closed', 'rejected']) {
    for (const role of ['owner', 'editor', 'site_manager', 'viewer']) {
      assert.deepEqual(actions(status, role), [], `${status} ${role}`);
    }
  }
  for (const role of ['supervisor', 'hse', 'quality', 'pm', 'contractor_admin', 'worker', 'viewer', 'verifier']) {
    assert.deepEqual(actions('open', role), ['rejected'], role);
    assert.deepEqual(actions('in_progress', role), ['rejected'], role);
    assert.deepEqual(actions('resolved', role), ['verified', 'verification_failed'], role);
    assert.deepEqual(actions('verified', role), ['closed'], role);
    assert.deepEqual(actions('closed', role), [], role);
  }
  // The creator is allowed; the resolver never sees a verification-family action.
  assert.deepEqual(actions('open', 'owner', { createdBy: 'user-other' }), ['started', 'resolved', 'rejected', 'edit']);
  assert.deepEqual(actions('resolved', 'owner', { createdBy: 'user-other' }), ['verified', 'verification_failed']);
  assert.deepEqual(actions('resolved', 'owner', { resolvedBy: 'user-other' }), []);
  assert.deepEqual(actions('verified', 'owner', { resolvedBy: 'user-other' }), []);
  assert.deepEqual(actions('open', 'owner', { resolvedBy: 'user-other' }), ['started', 'resolved', 'edit']);
  // Demo, unknown roles and offline see no action.
  for (const role of ['demo_user', undefined, '', 'guest']) {
    assert.deepEqual(actions('open', role), [], String(role));
    assert.deepEqual(actions('resolved', role), [], String(role));
    assert.deepEqual(actions('verified', role), [], String(role));
  }
  assert.deepEqual(punchActions(punch({ status: 'open' }), { role: 'owner', userId: 'user-other', offline: true }), []);
  assert.equal(punchCanWrite('owner'), true);
  assert.equal(punchCanWrite('demo_user'), false);
  assert.equal(punchCanWrite('owner', true), false);
  assert.equal(punchCanVerify('viewer'), true);
  assert.equal(punchCanVerify('demo_user'), false);
  assert.equal(punchCanVerify('worker', true), false);
});

test('punch errors translate 403/409/404 and validation without the generic forbidden collapse', () => {
  const error = (status, code) => Object.assign(new Error('Synthetic error'), { status, code });
  const translate = value => punchErrorMessage(value, t, {
    verifyFamily: value?.verifyFamily,
  });
  const cases = [
    [error(409, 'PUNCH_ITEM_CONFLICT'), 'punchErrorConflict'],
    [error(409, 'PUNCH_ITEM_TRANSITION'), 'punchErrorTransition'],
    [error(409, 'PUNCH_ITEM_LOCKED'), 'punchErrorLocked'],
    [error(409, 'PUNCH_ITEM_AREA_IMMUTABLE'), 'punchErrorAreaImmutable'],
    [error(409, 'PUNCH_ITEM_RESOLVER_EXCLUDED'), 'punchErrorResolverExcluded'],
    [error(409, 'PUNCH_ITEM_BLOCKING'), 'punchErrorBlocking'],
    [error(404, 'PUNCH_ITEM_NOT_FOUND'), 'punchErrorNotFound'],
    [error(404, 'PUNCH_ITEM_PLACE_NOT_FOUND'), 'punchErrorAreaRef'],
    [error(404, 'PUNCH_ITEM_ASSET_NOT_FOUND'), 'punchErrorAreaRef'],
    [error(404, 'PUNCH_ITEM_TEAM_NOT_FOUND'), 'punchErrorResponsibleRef'],
    [error(404, 'PUNCH_ITEM_COMPANY_NOT_FOUND'), 'punchErrorResponsibleRef'],
    [error(400, 'VALIDATION_ERROR'), 'invalidData'],
  ];
  for (const [failure, key] of cases) assert.equal(translate(failure), t(key), failure.code);
  assert.equal(punchErrorMessage(error(403, 'FORBIDDEN'), t, { verifyFamily: true }), t('punchErrorVerifyForbidden'));
  assert.notEqual(t('punchErrorVerifyForbidden'), t('forbidden'));
  assert.equal(punchErrorMessage(error(403, 'FORBIDDEN'), t), t('forbidden'));
  assert.equal(punchErrorMessage(new Error('punchReasonRequired'), t), t('punchReasonRequired'));
  assert.equal(punchErrorMessage(new Error('Failed to fetch'), t), t('apiError'));
  assert.ok(appSource.includes("PUNCH_ITEM_BLOCKING: 'punchErrorBlocking'"));
  assert.match(appSource, /punchErrorMessage\(error, t/);
  assert.match(appSource, /error\.status === 409/);
  assert.match(appSource, /freshApi\.getPunchItem\(id\)/);
  assert.match(appSource, /punchConflictReloaded/);
  assert.match(appSource, /PUNCH_ITEM_NOT_FOUND/);
});

test('create and edit forms cover the minimum contract, XOR and registry fallback', () => {
  const withRegistry = punchCreateFormMarkup(context('owner'));
  assert.match(withRegistry, /id="punch-create-form"/);
  assert.match(withRegistry, /data-punch-form="create"/);
  assert.match(withRegistry, /name="title" required maxlength="300"/);
  assert.match(withRegistry, /name="description" rows="4" required maxlength="20000"/);
  assert.match(withRegistry, /name="severity" required/);
  for (const value of ['blocking', 'major', 'minor']) assert.match(withRegistry, new RegExp(`value="${value}"`));
  assert.match(withRegistry, /name="areaKind" data-punch-area-kind required/);
  assert.match(withRegistry, /name="placeId" data-punch-area-select="place"/);
  assert.match(withRegistry, /name="assetId" data-punch-area-select="asset"/);
  assert.match(withRegistry, /value="place-1">Synthetic place · PL-01/);
  assert.match(withRegistry, /value="asset-1">TAG-01 · Synthetic pump/);
  assert.match(withRegistry, /name="responsibleKind" data-punch-resp-kind required/);
  assert.match(withRegistry, /name="responsibleTeamId" data-punch-resp-select="team"/);
  assert.match(withRegistry, /name="responsibleCompanyId" data-punch-resp-select="company"/);
  assert.match(withRegistry, /data-punch-area-field="asset"[^>]*hidden/);
  assert.match(withRegistry, /data-punch-area-select="asset" disabled/);

  const prefilled = punchCreateFormMarkup(context('owner', { prefill: { kind: 'asset', ref: 'asset-1' } }));
  assert.match(prefilled, /data-punch-area-select="asset" required/);
  assert.match(prefilled, /value="asset-1" selected/);
  assert.match(prefilled, /data-punch-area-select="place" disabled/);
  const prefilledPlace = punchCreateFormMarkup(context('owner', { prefill: { kind: 'place', ref: 'place-1' } }));
  assert.match(prefilledPlace, /value="place-1" selected/);

  const fallback = punchCreateFormMarkup(context('owner', { registryVisible: false, teams: [], companies: [] }));
  assert.match(fallback, /name="responsibleId" data-punch-resp-id required/);
  assert.match(fallback, /Inserisci l’identificativo UUID/);
  assert.equal(fallback.includes('data-punch-resp-select'), false);
  const emptyRegistry = punchCreateFormMarkup(context('owner', { teams: [], companies: [] }));
  assert.match(emptyRegistry, /name="responsibleId"/);

  const noAreas = punchCreateFormMarkup(context('owner', { places: [], assets: [] }));
  assert.match(noAreas, /Nessun luogo o asset attivo disponibile/);
  assert.match(noAreas, /data-punch-no-areas="1"/);
  assert.match(noAreas, /<button type="submit" class="primary" disabled>/);
  const archived = punchCreateFormMarkup(context('owner', {
    places: [{ id: 'place-1', name: 'Old place', archived_at: '2026-01-01T00:00:00.000Z' }], assets: [],
  }));
  assert.match(archived, /data-punch-no-areas="1"/);

  const edit = punchEditFormMarkup(punch({ severity: 'blocking', status: 'open', version: 5 }), context('owner'));
  assert.match(edit, /data-punch-form="edit"/);
  assert.match(edit, /data-punch="punch-1"/);
  assert.match(edit, /data-version="5"/);
  assert.match(edit, /name="version" value="5"/);
  assert.match(edit, /data-punch-team="team-1"/);
  assert.match(edit, /data-punch-company=""/);
  assert.match(edit, /Luogo · Synthetic place · PL-01/);
  assert.equal(/name="placeId"|name="assetId"|name="place_id"|name="asset_id"/.test(edit), false);
  const noVerify = punchEditFormMarkup(punch({ severity: 'blocking', status: 'open' }),
    context('demo_user', { offline: false }));
  assert.match(noVerify, /value="major"[^>]*disabled/);
  assert.match(noVerify, /value="minor"[^>]*disabled/);
  assert.match(noVerify, /capability verify/);
});

test('the shell wires punch as the fourth Assurance entry, online-only and without a write queue', () => {
  assert.equal(initialView({ width: 1280, hash: '#punch' }), 'punch');
  assert.equal(NAV_ITEMS.includes('punch'), true);
  assert.equal(navLabel('punch'), 'punch');
  const assurance = navHubs({ quality: true }).find(hub => hub.id === 'assurance').items;
  assert.deepEqual(assurance.slice(0, 4), ['itp', 'wirs', 'quality', 'punch']);
  assert.deepEqual(visibleModules(['punch'], { quality: true }), ['punch']);
  assert.deepEqual(visibleModules(['punch'], { quality: 0 }), []);
  assert.deepEqual(visibleModules(['punch'], {}), []);
  const more = renderMoreMenu({ modules: { quality: true }, icon: key => `<i>${key}</i>`, t });
  assert.match(more, /data-hub="assurance"[\s\S]*href="#itp"[\s\S]*href="#quality"[\s\S]*href="#punch"/);

  const renderer = appSource.slice(appSource.indexOf('function renderPunch()'),
    appSource.indexOf('async function showPunchCreate('));
  assert.ok(renderer.length > 0);
  assert.match(renderer, /if \(view !== 'punch' \|\| !moduleVisible\('punch'\)\) return;/);
  assert.match(renderer, /offline \|\| !navigator\.onLine/);
  assert.match(renderer, /empty\('coreOnlineOnly', 'coreOnlineHint'\)/);
  assert.ok(renderer.indexOf('moduleVisible') < renderer.indexOf('loadPunchList'));
  assert.match(renderer, /writable \? button\('punchNew', 'punch-new', '', 'primary'\) : ''/);
  assert.match(appSource, /\{ today: renderToday,[^\n]*itp: renderItp, punch: renderPunch,/);
  assert.match(appSource, /punch: 'moduli\/qualita\/'/);
  assert.match(appSource, /'client_messages', 'wirs', 'itp'\]\.includes\(module\) && module !== 'punch'/);
  assert.match(appSource, /data-punch-form/);
  assert.match(appSource, /submitPunchForm/);
  assert.match(appSource, /punchErrorMessage\(error, t/);
  assert.match(appSource, /punchFilters\[event\.target\.dataset\.punchFilter\]/);
  assert.match(appSource, /punchFilters = \{ status: '', severity: '', area: '' \}/);
  assert.match(appSource, /'punch-new': \(\) => \{[\s\S]*target\.dataset\.punchKind[\s\S]*target\.dataset\.punchRef[\s\S]*showPunchCreate\(kind && ref \? \{ kind, ref \} : null\)/);
  assert.match(appSource, /punchCreate: moduleVisible\('quality'\) && punchCanWrite\(role\(\), offline \|\| !navigator\.onLine\)/);
  assert.match(submit2(), /const wasAreasView = view === 'areas'/);
  assert.match(submit2(), /if \(wasPunchView \|\| wasAreasView\) render\(\)/);
  assert.match(appSource, /'punch-open': \(\) => \{ void showPunchDetail\(id\); \}/);
  assert.match(appSource, /'punch-reload': \(\) => \{ invalidatePunch\(siteId\); render\(\); \}/);
  assert.match(appSource, /'punch-clear-filters': \(\) => \{ punchFilters = \{ status: '', severity: '', area: '' \}; render\(\); \}/);
  assert.match(appSource, /data-punch-area-kind/);
  assert.match(appSource, /data-punch-resp-kind/);

  const selectSite = appSource.slice(appSource.indexOf('function selectSite(id)'),
    appSource.indexOf('function showModal('));
  assert.match(selectSite, /punchCache\.clear\(\); punchLoading\.clear\(\)/);
  assert.match(selectSite, /punchReferenceCache\.clear\(\)/);
  assert.match(selectSite, /punchFilters = \{ \.\.\.punchFilters, area: '' \}/);
  const clearSession = appSource.slice(appSource.indexOf('function clearSession('),
    appSource.indexOf('// Counts pending 401 invalidations'));
  assert.match(clearSession, /punchCache\.clear\(\); punchLoading\.clear\(\)/);
  assert.match(clearSession, /punchReferenceCache\.clear\(\)/);

  const submit = submit2();
  assert.match(submit, /placeId && assetId/);
  assert.match(submit, /teamId && companyId/);
  assert.match(submit, /freshApi\.createPunchItem/);
  assert.match(submit, /freshApi\.updatePunchItem/);
  assert.match(submit, /freshApi\.recordPunchItemEvent/);
  assert.doesNotMatch(renderer + submit, /addOp|queueOp|enqueue|localStorage|sessionStorage/);
  assert.match(submit, /punchConflictReloaded/);
  assert.doesNotMatch(submit, /retry|addOp|queueOp|enqueue/);
  const openDetail = appSource.slice(appSource.indexOf('async function openPunchDetail('),
    appSource.indexOf('async function showPunchDetail('));
  assert.match(openDetail, /\{ detail: true \}/);
  const showDetail = appSource.slice(appSource.indexOf('async function showPunchDetail('),
    appSource.indexOf('async function submitPunchForm('));
  assert.match(showDetail, /\{ detail: true \}/);
});

function submit2() {
  return appSource.slice(appSource.indexOf('async function submitPunchForm('),
    appSource.indexOf('function auditEntityType()'));
}

test('the service worker, browser allowlists and styles ship the punch module', () => {
  assert.match(swSource, /'\.\/punch-list-ui\.mjs'/);
  assert.match(swSource, /const VERSION = 'siteassistant-v15-154';/);
  const swVersion = Number(/const VERSION = 'siteassistant-v15-(\d+)'/.exec(swSource)?.[1]);
  assert.ok(swVersion > 132, `cache version ${swVersion}`);
  assert.match(browserC03, /'punch-list-ui\.mjs'/);
  assert.match(browserQuality, /'punch-list-ui\.mjs'/);
  const badgeReset = cssSource.indexOf('.badge { background: var(--surface-2); color: var(--ink-2); border-color: var(--rule); }');
  assert.ok(badgeReset >= 0);
  for (const selector of ['.badge.punch-severity-blocking', '.badge.punch-severity-major',
    '.badge.punch-severity-minor', '.badge.punch-status-open', '.badge.punch-status-in_progress',
    '.badge.punch-status-resolved', '.badge.punch-status-verified', '.badge.punch-status-closed',
    '.badge.punch-status-rejected']) {
    const at = cssSource.indexOf(selector);
    assert.ok(at > badgeReset, `${selector} must follow the .badge reset`);
    const body = cssSource.slice(at, cssSource.indexOf('}', at));
    assert.doesNotMatch(body, /#[0-9a-f]{3,8}/i, `${selector} must use tokens`);
    assert.match(body, /var\(--/);
  }
});

test('the edit payload omits unchanged responsible fields and sends them only on change', () => {
  const input = { version: 3, title: 'Title', description: 'Description', severity: 'major' };
  const unchangedTeam = punchEditPayload(
    { responsibleTeamId: 'team-archived', responsibleCompanyId: null },
    { ...input, responsibleTeamId: 'team-archived', responsibleCompanyId: null });
  assert.deepEqual(unchangedTeam, { version: 3, title: 'Title', description: 'Description', severity: 'major' });
  assert.equal('responsibleTeamId' in unchangedTeam, false);
  assert.equal('responsibleCompanyId' in unchangedTeam, false);

  const changedTeam = punchEditPayload(
    { responsibleTeamId: 'team-archived', responsibleCompanyId: null },
    { ...input, responsibleTeamId: 'team-new', responsibleCompanyId: null });
  assert.deepEqual(changedTeam, {
    version: 3, title: 'Title', description: 'Description', severity: 'major',
    responsibleTeamId: 'team-new', responsibleCompanyId: null,
  });
  const switchedCompany = punchEditPayload(
    { responsibleTeamId: 'team-archived', responsibleCompanyId: null },
    { ...input, responsibleTeamId: null, responsibleCompanyId: 'company-new' });
  assert.deepEqual(switchedCompany, {
    version: 3, title: 'Title', description: 'Description', severity: 'major',
    responsibleTeamId: null, responsibleCompanyId: 'company-new',
  });
});

const submitPunchSource = appSource.slice(appSource.indexOf('async function submitPunchForm(form) {'),
  appSource.indexOf('// Inspection and test plan (ITP) register.'));

function createPunchSubmitRuntime(freshApi) {
  class FakeFormData {
    constructor(form) { this.form = form; }
    *[Symbol.iterator]() { yield* this.form._entries; }
  }
  const runtime = createContext({
    siteId: 'site-1',
    view: 'punch',
    modalVersion: 2,
    offline: false,
    navigator: { onLine: true },
    FormData: FakeFormData,
    role: () => 'owner',
    punchCanWrite: () => true,
    punchCanVerify: () => true,
    punchEditPayload,
    freshApi,
    t: key => messages.it[key] ?? key,
    punchErrorMessage: (error, translate) => translate(error?.code || 'apiError'),
    invalidatePunch: () => {},
    render: () => {},
    openPunchDetail: async () => {},
    closeModal: () => {},
    toast: () => {},
  });
  runInContext(submitPunchSource, runtime);
  return runtime;
}

function fakePunchEditForm({ currentTeam = '', currentCompany = '', entries }) {
  return { dataset: { punchForm: 'edit', punch: 'punch-1', version: '3',
    punchTeam: currentTeam, punchCompany: currentCompany }, _entries: entries };
}

test('editing only the title of an item assigned to an archived team omits responsible and saves', async () => {
  const calls = [];
  const runtime = createPunchSubmitRuntime({
    updatePunchItem: async (id, payload) => {
      calls.push({ id, payload });
      if (payload.responsibleTeamId === 'team-archived') {
        throw Object.assign(new Error('Team not found'), { status: 404, code: 'PUNCH_ITEM_TEAM_NOT_FOUND' });
      }
      return { id, ...payload, status: 'open', version: 4 };
    },
    getPunchItem: async () => null,
  });
  runtime.form = fakePunchEditForm({
    currentTeam: 'team-archived',
    entries: [['version', '3'], ['title', 'Updated title'], ['description', 'Synthetic description'],
      ['severity', 'major'], ['responsibleKind', 'team'], ['responsibleTeamId', 'team-archived']],
  });
  const saved = await runInContext('submitPunchForm(form)', runtime);
  assert.equal(saved.version, 4);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].payload.title, 'Updated title');
  assert.equal('responsibleTeamId' in calls[0].payload, false);
  assert.equal('responsibleCompanyId' in calls[0].payload, false);

  runtime.form = fakePunchEditForm({
    currentTeam: 'team-archived',
    entries: [['version', '3'], ['title', 'Updated title'], ['description', 'Synthetic description'],
      ['severity', 'major'], ['responsibleKind', 'team'], ['responsibleTeamId', 'team-new']],
  });
  await runInContext('submitPunchForm(form)', runtime);
  assert.equal(calls.length, 2);
  assert.equal(calls[1].payload.responsibleTeamId, 'team-new');
  assert.equal(calls[1].payload.responsibleCompanyId, null);

  // A changed responsible is sent to the server and validated there.
  runtime.form = fakePunchEditForm({
    currentTeam: 'team-1',
    entries: [['version', '3'], ['title', 'Updated title'], ['description', 'Synthetic description'],
      ['severity', 'major'], ['responsibleKind', 'team'], ['responsibleTeamId', 'team-archived']],
  });
  await assert.rejects(() => runInContext('submitPunchForm(form)', runtime),
    error => error.code === 'PUNCH_ITEM_TEAM_NOT_FOUND');
  assert.equal(calls.at(-1).payload.responsibleTeamId, 'team-archived');
});

test('the assigned responsible stays selectable and every loaded registry item is offered', () => {
  const manyTeams = Array.from({ length: 60 }, (_, index) => ({
    id: `team-${index + 1}`, name: `Synthetic Team ${index + 1}`,
  }));
  const create = punchCreateFormMarkup(context('owner', { teams: manyTeams }));
  assert.match(create, /value="team-60">Synthetic Team 60<\/option>/);

  const outTeam = punch({ responsibleTeamId: 'team-archived', responsibleCompanyId: null });
  const editTeam = punchEditFormMarkup(outTeam, context('owner', { teams: manyTeams }));
  assert.match(editTeam, /value="team-archived" selected>Non disponibile<\/option>/);
  const outCompany = punch({ responsibleTeamId: null, responsibleCompanyId: 'company-archived' });
  const editCompany = punchEditFormMarkup(outCompany, context('owner', {
    companies: [{ id: 'company-1', name: 'Synthetic Company' }],
  }));
  assert.match(editCompany, /value="company-archived" selected>Non disponibile<\/option>/);
});

const punchRuntimeSource = [
  appSource.slice(appSource.indexOf('async function loadPages(load) {'),
    appSource.indexOf('async function saveLanguagePreference() {')),
  appSource.slice(appSource.indexOf('function punchCacheKey(user, selected, filters) {'),
    appSource.indexOf('function renderPunch() {')),
].join('\n');

function createPunchRuntime(freshApi) {
  const runtime = createContext({
    session: { user: { id: 'user-1' } },
    siteId: 'site-1',
    punchCache: new Map(),
    punchLoading: new Map(),
    punchReferenceCache: new Map(),
    punchReferenceLoading: new Map(),
    punchEpoch: 0,
    PUNCH_LIST_LIMIT: 500,
    moduleVisible: name => name === 'registry' || name === 'punch',
    loadReferenceMembers: async () => [],
    invalidateReferenceCaches: () => {},
    freshApi,
  });
  runInContext(punchRuntimeSource, runtime);
  return runtime;
}

test('punch references load every registry page and keep an out-of-list assignee', async () => {
  const allTeams = Array.from({ length: 430 }, (_, index) => ({
    id: `team-${index + 1}`, name: `Synthetic Team ${index + 1}`,
  }));
  const allCompanies = [{ id: 'company-1', name: 'Synthetic Company' }];
  const registryCalls = [];
  const runtime = createPunchRuntime({
    listPlaces: async () => [],
    listAssets: async () => [],
    listRegistry: async (selected, collection, options = {}) => {
      const limit = options.limit ?? 50, offset = options.offset ?? 0;
      registryCalls.push({ collection, limit, offset });
      const rows = collection === 'teams' ? allTeams : allCompanies;
      return rows.slice(offset, offset + limit);
    },
    getRegistry: async (selected, collection, id) => {
      if (collection === 'teams' && id === 'team-archived') return { id, name: 'Archived Synthetic Team' };
      if (collection === 'companies' && id === 'company-archived') return { id, name: 'Archived Synthetic Company' };
      return null;
    },
    listPunchItems: async () => [],
  });
  const references = await runInContext(`loadPunchReferences('site-1', null, { force: true })`, runtime);
  assert.equal(references.teams.length, 430);
  assert.equal(references.teams.at(-1).id, 'team-430');
  const teamCalls = registryCalls.filter(call => call.collection === 'teams');
  assert.deepEqual(teamCalls.map(call => call.offset), [0, 200, 400]);
  assert.ok(teamCalls.every(call => call.limit === 200));

  const outTeam = punch({ responsibleTeamId: 'team-archived', responsibleCompanyId: null });
  const withTeam = await runInContext(
    `loadPunchReferences('site-1', ${JSON.stringify(outTeam)}, { force: true })`, runtime);
  assert.ok(withTeam.teams.some(team => team.id === 'team-archived' && team.name === 'Archived Synthetic Team'));
  const outCompany = punch({ responsibleTeamId: null, responsibleCompanyId: 'company-archived' });
  const withCompany = await runInContext(
    `loadPunchReferences('site-1', ${JSON.stringify(outCompany)}, { force: true })`, runtime);
  assert.ok(withCompany.companies.some(company => company.id === 'company-archived'
    && company.name === 'Archived Synthetic Company'));
  const missing = punch({ responsibleTeamId: 'team-missing', responsibleCompanyId: null });
  const withMissing = await runInContext(
    `loadPunchReferences('site-1', ${JSON.stringify(missing)}, { force: true })`, runtime);
  assert.ok(withMissing.teams.some(team => team.id === 'team-missing'));
});

test('a deferred punch response cannot repopulate the cache after a mutation epoch', async () => {
  const deferred = () => {
    let resolve, reject;
    const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
    return { promise, resolve, reject };
  };
  const first = deferred(), second = deferred();
  let calls = 0;
  const runtime = createPunchRuntime({
    listPunchItems: async () => {
      calls += 1;
      return calls === 1 ? first.promise : second.promise;
    },
    listPlaces: async () => [],
    listAssets: async () => [],
    listRegistry: async () => [],
    getRegistry: async () => null,
  });
  const filters = { status: '', severity: '', area: '' };
  const pendingFirst = runInContext(`loadPunchList('site-1', ${JSON.stringify(filters)})`, runtime);
  assert.equal(calls, 1);
  runInContext(`invalidatePunch('site-1')`, runtime);
  const pendingSecond = runInContext(`loadPunchList('site-1', ${JSON.stringify(filters)})`, runtime);
  assert.equal(calls, 2, 'a mutation must not reuse the in-flight request');
  assert.notEqual(pendingFirst, pendingSecond);

  const freshRow = punch({ id: 'fresh', title: 'Fresh synthetic row' });
  second.resolve([freshRow]);
  const freshRows = await pendingSecond;
  assert.equal(freshRows[0].title, 'Fresh synthetic row');
  const key = runInContext(`punchCacheKey('user-1', 'site-1', ${JSON.stringify(filters)})`, runtime);
  assert.equal(runtime.punchCache.get(key)[0].title, 'Fresh synthetic row');

  const staleRow = punch({ id: 'stale', title: 'Stale synthetic row' });
  first.resolve([staleRow]);
  await pendingFirst;
  assert.equal(runtime.punchCache.get(key)[0].title, 'Fresh synthetic row');
  assert.equal(runtime.punchCache.get(key)[0].id, 'fresh');
});

test('the punch module stays pure and DOM-free', () => {
  assert.doesNotMatch(moduleSource, /\bdocument\./);
  assert.doesNotMatch(moduleSource, /\bwindow\./);
  assert.doesNotMatch(moduleSource, /\bfetch\(/);
  assert.doesNotMatch(moduleSource, /\blocalStorage|\bsessionStorage/);
  assert.match(moduleSource, /export function punchDetailMarkup/);
  assert.match(moduleSource, /export function punchErrorMessage/);
  assert.match(moduleSource, /export function punchCreateFormMarkup/);
  assert.match(moduleSource, /export function punchEditFormMarkup/);
});
