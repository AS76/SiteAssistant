import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

import { messages } from '../app/i18n.mjs';
import { createApi, qualityItpFromApi, qualityItpPayload } from '../app/api.mjs';
import { initialView, navHubs, visibleModules } from '../app/domain.mjs';
import { NAV_ITEMS, navLabel, renderMoreMenu } from '../app/navigation.mjs';
import {
  itpActions, itpCanVerify, itpCanWrite, itpCreateFormMarkup, itpDetailMarkup, itpErrorMessage,
  itpEventKey, itpFiltersMarkup, itpIsReadOnly, itpListMarkup, itpMessageKeys, itpRow,
  itpStatusKey, itpTypeKey, normalizeQualityItp, QUALITY_ITP_LIST_LIMIT,
} from '../app/quality-itp-ui.mjs';

const moduleSource = await readFile(new URL('../app/quality-itp-ui.mjs', import.meta.url), 'utf8');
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
    { user_id: 'user-verifier', name: 'Synthetic Verifier' }],
  places: [{ id: 'place-1', name: 'Synthetic place', code: 'PL-01' }],
  documents: [{ id: 'doc-1', displayNumber: 'DOC-001',
    revisions: [{ id: 'rev-1', seq: 2, label: 'B' }] }],
  progressItems: [{ id: 'progress-1', description: 'Synthetic activity' }],
  progressSelectable: true,
  filters: { status: '', type: '' },
  ...extra,
});
const itp = (extra = {}) => ({
  id: 'itp-1', siteId: 'site-1', code: 'ITP-001', type: 'hold',
  title: 'Synthetic ITP point', acceptanceCriteria: 'Synthetic acceptance criterion',
  placeId: 'place-1', siteProgressItemId: 'progress-1', documentRevisionId: 'rev-1',
  status: 'planned', version: 1,
  createdBy: 'user-creator', createdAt: '2026-02-01T08:00:00.000Z',
  updatedAt: '2026-02-01T08:00:00.000Z', verifiedBy: null, verifiedAt: null,
  releasedBy: null, releasedAt: null, rejectedBy: null, rejectedAt: null,
  events: [{ id: 'ev-1', pointId: 'itp-1', event: 'created', actorId: 'user-creator',
    at: '2026-02-01T08:00:00.000Z', note: null, version: 1 }],
  wirs: [],
  ...extra,
});

test('every ITP i18n key exists in both languages and is translated', () => {
  assert.ok(itpMessageKeys.length > 80);
  for (const key of itpMessageKeys) {
    for (const language of ['it', 'en']) {
      assert.equal(typeof messages[language][key], 'string', `${language}: ${key}`);
      assert.ok(messages[language][key].trim().length > 0, `${language} empty: ${key}`);
    }
    assert.notEqual(messages.it[key], messages.en[key], `untranslated: ${key}`);
  }
  assert.equal(messages.it.itp, 'Punti ITP');
  assert.equal(messages.en.itp, 'ITP points');
});

test('the ITP normalization and API mapper accept camelCase and snake_case', () => {
  const normalized = normalizeQualityItp({
    id: 'itp-1', site_id: 'site-1', code: 'ITP-001', type: 'witness', title: 'Synthetic',
    acceptance_criteria: 'Criterion', site_progress_item_id: null, status: 'ready', version: '3',
    created_by: 'user-creator', created_at: '2026-02-01T08:00:00.000Z',
    events: [{ id: 'ev-2', point_id: 'itp-1', event: 'ready', actor_id: 'user-creator',
      at: '2026-02-02T08:00:00.000Z', note: 'Synthetic note', version: '2' }],
    wirs: [{ id: 'wir-1', number: '2', display_number: 'WIR-0002', title: 'Synthetic WIR',
      status: 'passed', requested_at: '2026-02-01T08:00:00.000Z',
      inspected_at: '2026-02-02T09:00:00.000Z' }],
  });
  assert.equal(normalized.siteId, 'site-1');
  assert.equal(normalized.siteProgressItemId, null);
  assert.equal(normalized.acceptanceCriteria, 'Criterion');
  assert.equal(normalized.version, 3);
  assert.equal(normalized.createdBy, 'user-creator');
  assert.equal(normalized.events[0].actorId, 'user-creator');
  assert.equal(normalized.events[0].version, 2);
  assert.equal(normalized.wirs[0].displayNumber, 'WIR-0002');
  assert.equal(normalized.wirs[0].number, 2);
  assert.equal(normalized.wirs[0].inspectedAt, '2026-02-02T09:00:00.000Z');
  assert.equal(normalizeQualityItp(null), null);

  const mapped = qualityItpFromApi({
    id: 'itp-1', site_id: 'site-1', code: 'ITP-001', acceptance_criteria: 'Criterion',
    created_by: 'user-creator', events: [{ id: 'ev-1', actor_id: 'user-creator',
      point_id: 'itp-1', event: 'created', at: '2026-02-01T08:00:00.000Z' }],
    wirs: [{ id: 'wir-1', number: '2', display_number: 'WIR-0002', title: 'Synthetic WIR',
      status: 'passed', requested_at: '2026-02-01T08:00:00.000Z',
      inspected_at: '2026-02-02T09:00:00.000Z' }],
  });
  assert.equal(mapped.siteId, 'site-1');
  assert.equal(mapped.acceptanceCriteria, 'Criterion');
  assert.equal(mapped.createdBy, 'user-creator');
  assert.equal(mapped.events[0].actorId, 'user-creator');
  assert.equal(mapped.wirs[0].displayNumber, 'WIR-0002');
  assert.equal(mapped.wirs[0].title, 'Synthetic WIR');
  assert.equal(normalizeQualityItp(mapped).events[0].actorId, 'user-creator');
  assert.equal(qualityItpFromApi(null), null);
});

test('the ITP payload keeps omitted fields out and never invents a version', () => {
  assert.deepEqual(qualityItpPayload({ version: 2 }), { version: 2 });
  assert.deepEqual(qualityItpPayload({ acceptance_criteria: null }), { acceptance_criteria: null });
  assert.deepEqual(qualityItpPayload({ acceptanceCriteria: 'Criterion' }), { acceptance_criteria: 'Criterion' });
  assert.deepEqual(qualityItpPayload({ note: 'x', event: 'verified' }), { event: 'verified', note: 'x' });
  assert.deepEqual(qualityItpPayload({
    siteId: 'site-1', site_id: 'ignored', code: 'ITP-001', type: 'witness', title: 'Title',
    placeId: 'place-1', siteProgressItemId: null, documentRevisionId: null,
  }), {
    site_id: 'site-1', code: 'ITP-001', type: 'witness', title: 'Title',
    place_id: 'place-1', site_progress_item_id: null, document_revision_id: null,
  });
});

test('api client sends the documented ITP paths, methods and snake_case bodies', async () => {
  const calls = [];
  const reply = value => ({ status: 200, ok: true, headers: { get: () => null }, json: async () => value });
  const api = createApi({
    baseUrl: 'https://api.example.invalid',
    fetchImpl: async (url, options) => {
      calls.push({ url, options });
      if (options?.method === 'POST' && url.endsWith('/events')) {
        return reply({ id: 'itp-1', site_id: 'site-1', version: 3, events: [{ id: 'ev-2', event: 'rejected' }] });
      }
      if (options?.method === 'POST') {
        return reply({ id: 'itp-1', site_id: 'site-1', status: 'planned', version: 1, events: [] });
      }
      if (url.endsWith('/itp-1')) {
        return reply({ id: 'itp-1', site_id: 'site-1', events: [{ id: 'ev-1', event: 'created' }] });
      }
      return reply([{ id: 'itp-1', site_id: 'site-1', code: 'ITP-001', version: 1 }]);
    },
  });
  const list = await api.listQualityItpPoints('site-1', { status: 'ready', type: 'witness' });
  assert.equal(calls.at(-1).url,
    'https://api.example.invalid/api/quality/itp-points?site_id=site-1&status=ready&type=witness&limit=500');
  assert.equal(calls.at(-1).options.method, undefined);
  assert.equal(list[0].siteId, 'site-1');

  const detail = await api.getQualityItpPoint('itp-1');
  assert.equal(calls.at(-1).url, 'https://api.example.invalid/api/quality/itp-points/itp-1');
  assert.equal(detail.events[0].event, 'created');

  await api.createQualityItpPoint({
    siteId: 'site-1', code: 'ITP-001', type: 'hold', title: 'Title',
    acceptanceCriteria: 'Criterion', siteProgressItemId: 'progress-1',
  });
  assert.equal(calls.at(-1).url, 'https://api.example.invalid/api/quality/itp-points');
  assert.equal(calls.at(-1).options.method, 'POST');
  assert.deepEqual(JSON.parse(calls.at(-1).options.body), {
    site_id: 'site-1', code: 'ITP-001', type: 'hold', title: 'Title',
    acceptance_criteria: 'Criterion', site_progress_item_id: 'progress-1',
  });

  const updated = await api.recordQualityItpEvent('itp-1', {
    event: 'rejected', version: 2, note: 'Synthetic reason',
  });
  assert.equal(calls.at(-1).url, 'https://api.example.invalid/api/quality/itp-points/itp-1/events');
  assert.equal(calls.at(-1).options.method, 'POST');
  assert.deepEqual(JSON.parse(calls.at(-1).options.body), {
    event: 'rejected', version: 2, note: 'Synthetic reason',
  });
  assert.equal(updated.events[0].event, 'rejected');
  assert.equal('updateQualityItpPoint' in api, false);
});

test('the list exposes filters, required columns, badges and server-side filter values', () => {
  const filters = itpFiltersMarkup({ status: 'ready', type: 'witness' }, context('viewer'));
  assert.match(filters, /data-itp-filter="status"/);
  assert.match(filters, /data-itp-filter="type"/);
  assert.match(filters, /value="ready" selected/);
  assert.match(filters, /value="witness" selected/);
  for (const value of ['', 'planned', 'ready', 'verified', 'released', 'rejected']) {
    assert.match(filters, new RegExp(`value="${value}"`));
  }
  for (const value of ['', 'hold', 'witness']) assert.match(filters, new RegExp(`value="${value}"`));

  const html = itpListMarkup([itp({ status: 'ready', type: 'witness' })], context('viewer'));
  for (const label of ['Codice', 'Tipo', 'Titolo', 'Stato', 'Attività collegata', 'Creato il']) {
    assert.match(html, new RegExp(label));
  }
  assert.match(html, /class="quality-table itp-table mobile-card-table"/);
  assert.match(html, /data-label="Codice"/);
  assert.match(html, /data-command="itp-open" data-id="itp-1"/);
  assert.match(html, /itp-type-witness/);
  assert.match(html, /itp-status-ready/);
  assert.match(html, /◆/);
  assert.match(html, /data-progress-item-id="progress-1">Synthetic activity<\/span>/);
  assert.doesNotMatch(html, />Synthetic activity · progress-1</);
  assert.match(html, /ITP-001/);
  const unlinked = itpListMarkup([itp({ type: 'witness', siteProgressItemId: null })], context('viewer'));
  assert.match(unlinked, /data-label="Attività collegata">—<\/td>/);
});

test('list markup escapes hostile values and uses distinct empty states without an empty table', () => {
  const linkedId = '11111111-1111-4111-8111-111111111111';
  const row = itp({
    code: '<b>ITP-001</b>', title: '<img src=x onerror=alert(1)>',
    acceptanceCriteria: '<script>alert(1)</script>', siteProgressItemId: linkedId,
  });
  const html = itpListMarkup([row], context('viewer'));
  assert.match(html, /&lt;b&gt;ITP-001&lt;\/b&gt;/);
  assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt;/);
  // The activity is not in the loaded list: the cell names its type and a short
  // reference, and the complete value stays in the data attribute.
  assert.match(html, new RegExp(`data-progress-item-id="${linkedId}">Elemento di avanzamento · 11111111…1111</span>`));
  const cellText = /data-progress-item-id="[^"]*">([^<]*)<\/span>/.exec(html)[1];
  assert.equal(cellText.includes(linkedId), false);
  assert.doesNotMatch(html, /<img src=x|<script>/i);

  const empty = itpListMarkup([], context('viewer'));
  assert.match(empty, /Nessun punto ITP per questo cantiere/);
  assert.match(empty, /un hold blocca l’avanzamento/);
  assert.doesNotMatch(empty, /<table/);

  const filtered = itpListMarkup([], context('viewer', { filters: { status: 'rejected', type: '' } }));
  assert.match(filtered, /Nessun punto ITP con questi filtri/);
  assert.match(filtered, /data-command="itp-clear-filters"/);
  assert.doesNotMatch(filtered, /<table/);

  assert.equal(QUALITY_ITP_LIST_LIMIT, 500);
  const page = Array.from({ length: QUALITY_ITP_LIST_LIMIT }, (_, index) => itp({ id: `itp-${index}` }));
  assert.match(itpListMarkup(page, context('viewer')), /al massimo 500 punti ITP/);
});

test('status, type and event labels cover server values and unknown values', () => {
  for (const [value, key] of [['planned', 'itpStatusPlanned'], ['ready', 'itpStatusReady'],
    ['verified', 'itpStatusVerified'], ['released', 'itpStatusReleased'], ['rejected', 'itpStatusRejected']]) {
    assert.equal(itpStatusKey(value), key);
  }
  assert.equal(itpStatusKey('unheard'), 'itpStatusUnknown');
  assert.equal(itpTypeKey('hold'), 'itpTypeHold');
  assert.equal(itpTypeKey('witness'), 'itpTypeWitness');
  assert.equal(itpTypeKey('unheard'), 'itpTypeUnknown');
  for (const value of ['created', 'ready', 'notified', 'verified', 'released', 'rejected', 'waived']) {
    assert.equal(itpEventKey(value), `itpEvent${value[0].toUpperCase()}${value.slice(1)}`);
  }
  assert.equal(itpEventKey('unheard'), 'itpEventUnknown');
  assert.match(itpRow(itp({ status: 'unheard' }), context('viewer')), /Stato non riconosciuto/);
});

test('detail shows facts, references, acceptance criteria, timeline and escapes hostile text', () => {
  const row = itp({
    code: '<b>ITP-001</b>', title: '<svg onload=alert(1)>',
    acceptanceCriteria: '<script>alert(1)</script>',
    status: 'rejected', verifiedBy: 'user-verifier', verifiedAt: '2026-02-02T09:00:00.000Z',
    rejectedBy: 'user-verifier', rejectedAt: '2026-02-03T09:00:00.000Z',
    events: [{ id: 'ev-2', event: 'rejected', actorId: 'user-verifier',
      at: '2026-02-03T09:00:00.000Z', note: '<u>event</u>', version: 3 }],
  });
  const html = itpDetailMarkup(row, context('viewer'));
  for (const fragment of ['<b>ITP-001', '<svg onload', '<script>', '<u>']) {
    assert.equal(html.includes(fragment), false, fragment);
  }
  assert.match(html, /&lt;b&gt;ITP-001&lt;\/b&gt;/);
  assert.match(html, /&lt;svg onload=alert\(1\)&gt;/);
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.match(html, /&lt;u&gt;event&lt;\/u&gt;/);
  assert.match(html, /Synthetic activity/);
  assert.doesNotMatch(html, /Synthetic activity · progress-1/);
  assert.match(html, /Synthetic place · PL-01/);
  assert.match(html, /DOC-001 · B/);
  assert.match(html, /Synthetic Creator/);
  assert.match(html, /Synthetic Verifier/);
  assert.match(html, /Criterio di accettazione/);
  assert.match(html, /quality-timeline/);
  assert.match(html, /Cronologia/);
  assert.match(html, /Rifiuto registrato/);
  assert.match(html, /Sola lettura/);
  assert.equal(/<form/.test(html), false);

  const noEvents = itpDetailMarkup(itp({ events: [] }), context('viewer'));
  assert.match(noEvents, /Nessun evento registrato/);
  const missing = itpDetailMarkup(itp({
    placeId: null, documentRevisionId: null, siteProgressItemId: null,
  }), context('viewer'));
  assert.match(missing, /Nessuna attività collegata/);
  assert.match(missing, /Non disponibile/);

  const released = itpDetailMarkup(itp({
    status: 'released', verifiedBy: 'user-verifier', verifiedAt: '2026-02-02T09:00:00.000Z',
    releasedBy: 'user-verifier', releasedAt: '2026-02-03T09:00:00.000Z',
  }), context('owner', { userId: 'user-other' }));
  assert.equal(/<form/.test(released), false);
  assert.match(released, /Sola lettura/);
  assert.equal(itpIsReadOnly(itp({ status: 'rejected' })), true);
  assert.equal(itpIsReadOnly(itp({ status: 'planned' })), false);
});

test('unresolved ITP references show the neutral label instead of raw identifiers', () => {
  const uuid = {
    place: '11111111-1111-4111-8111-111111111111',
    revision: '33333333-3333-4333-8333-333333333333',
    member: '44444444-4444-4444-8444-444444444444',
  };
  for (const language of ['it', 'en']) {
    const translate = key => messages[language][key] ?? key;
    const html = itpDetailMarkup(itp({
      status: 'verified', verifiedBy: uuid.member, verifiedAt: '2026-02-02T09:00:00.000Z',
      createdBy: uuid.member, placeId: uuid.place, documentRevisionId: uuid.revision,
    }), context('viewer', {
      t: translate, language, places: [], documents: [], members: [],
    }));
    const neutral = language === 'it' ? 'Non disponibile' : 'Not available';
    assert.ok(html.split(neutral).length - 1 >= 4, language);
    assert.doesNotMatch(html, /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
  }
});

test('the linked activity is named by description and code, never by its identifier', () => {
  const uuid = '11111111-1111-4111-8111-111111111111';
  const short = '11111111…1111';
  // A resolved activity: description and, when the record carries one, its code.
  const coded = context('viewer', {
    progressItems: [{ id: 'progress-1', description: 'Synthetic activity', wbsCode: 'WBS 1.2' }],
  });
  assert.match(itpListMarkup([itp()], coded),
    /data-progress-item-id="progress-1">Synthetic activity · WBS 1\.2<\/span>/);
  const detail = itpDetailMarkup(itp(), coded);
  assert.match(detail, /Synthetic activity · WBS 1\.2/);
  assert.doesNotMatch(detail, /progress-1/);
  assert.match(itpCreateFormMarkup(coded),
    /<option value="progress-1">Synthetic activity · WBS 1\.2<\/option>/);
  // A record without a description still names its code; the identifier stays out.
  assert.match(itpDetailMarkup(itp({ siteProgressItemId: uuid }),
    context('viewer', { progressItems: [{ id: uuid, wbs_code: 'WBS 9' }] })), /WBS 9/);

  // An activity that cannot be named falls back to its type and a short reference:
  // the complete value survives only in the data attribute of the list cell.
  const unresolved = itp({ siteProgressItemId: uuid });
  const row = itpListMarkup([unresolved], context('viewer', { progressItems: [] }));
  assert.match(row, new RegExp(`data-progress-item-id="${uuid}">Elemento di avanzamento · ${short}</span>`));
  assert.equal(/data-progress-item-id="[^"]*">([^<]*)<\/span>/.exec(row)[1].includes(uuid), false);
  const unresolvedDetail = itpDetailMarkup(unresolved, context('viewer', { progressItems: [] }));
  assert.match(unresolvedDetail, new RegExp(`Elemento di avanzamento · ${short}`));
  assert.doesNotMatch(unresolvedDetail, /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
  // The create form keeps the identifier as the submitted value, never as the label.
  assert.match(itpCreateFormMarkup(context('owner', { progressItems: [{ id: uuid }] })),
    new RegExp(`<option value="${uuid}">Elemento di avanzamento · ${short}</option>`));
  assert.match(itpDetailMarkup(unresolved, context('viewer', {
    progressItems: [], t: key => messages.en[key] ?? key, language: 'en',
  })), new RegExp(`Site progress item · ${short}`));
});

test('a waived witness is displayed as released by waiver, never as missing positive verification', () => {
  const row = itp({
    type: 'witness', status: 'released', verifiedBy: null, verifiedAt: null,
    releasedBy: 'user-verifier', releasedAt: '2026-02-03T09:00:00.000Z',
    events: [{ id: 'ev-2', event: 'waived', actorId: 'user-verifier',
      at: '2026-02-03T09:00:00.000Z', note: 'Agreed absence', version: 3 }],
  });
  const html = itpDetailMarkup(row, context('viewer'));
  assert.match(html, /Rilasciato per rinuncia alla presenza/);
  assert.match(html, /Rinuncia alla presenza/);
  assert.equal(/<form/.test(html), false);
});

test('detail shows linked WIRs, opens them and explains the hold release requirement', () => {
  const linked = itp({
    status: 'verified', type: 'hold', verifiedBy: 'user-verifier',
    verifiedAt: '2026-02-02T09:00:00.000Z',
    wirs: [
      { id: 'wir-2', number: 2, displayNumber: '<b>WIR-0002</b>', title: '<img src=x onerror=alert(1)>',
        status: 'requested', requestedAt: '2026-02-03T08:00:00.000Z', inspectedAt: null },
      { id: 'wir-1', number: 1, displayNumber: 'WIR-0001', title: 'Synthetic passed inspection',
        status: 'passed', requestedAt: '2026-02-01T08:00:00.000Z',
        inspectedAt: '2026-02-02T09:00:00.000Z' },
    ],
  });
  const html = itpDetailMarkup(linked, context('viewer'));
  assert.match(html, /WIR collegate/);
  assert.match(html, /class="itp-wir-list"/);
  assert.match(html, /WIR-0002/);
  assert.match(html, /Synthetic passed inspection/);
  assert.match(html, /wir-status-passed/);
  assert.match(html, /Superata/);
  assert.match(html, /data-command="itp-wir-open" data-id="wir-1"/);
  assert.match(html, /Il rilascio del hold richiede una WIR collegata/);
  assert.equal(html.includes('<img src=x'), false);
  assert.equal(html.includes('<b>WIR-0002</b>'), false);
  assert.doesNotMatch(html, /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);

  const passed = itpDetailMarkup(itp({ status: 'verified', wirs: linked.wirs.slice(1) }), context('viewer'));
  assert.equal(passed.includes(t('itpHoldWirRequired')), false);
  const empty = itpDetailMarkup(itp({ status: 'verified' }), context('viewer'));
  assert.match(empty, /Nessuna WIR collegata a questo punto/);
  assert.match(empty, /Il rilascio del hold richiede una WIR collegata/);
  const released = itpDetailMarkup(itp({ status: 'released' }), context('viewer'));
  assert.equal(released.includes(t('itpHoldWirRequired')), false);
  const witness = itpDetailMarkup(itp({ type: 'witness', status: 'verified' }), context('viewer'));
  assert.equal(witness.includes(t('itpHoldWirRequired')), false);

  const ownerHtml = itpDetailMarkup(itp({ status: 'released' }), context('owner'));
  assert.match(ownerHtml, /data-command="itp-wir-new" data-id="itp-1"/);
  assert.match(ownerHtml, /Crea WIR per questo punto/);
  assert.equal(itpDetailMarkup(itp(), context('viewer')).includes('data-command="itp-wir-new"'), false);
  assert.equal(itpDetailMarkup(itp(), context('demo_user')).includes('data-command="itp-wir-new"'), false);
  assert.equal(itpDetailMarkup(itp(), context('owner', { offline: true }))
    .includes('data-command="itp-wir-new"'), false);
  assert.equal(itpDetailMarkup(itp(), context('owner', { wirCreate: false }))
    .includes('data-command="itp-wir-new"'), false);
});

test('the action matrix enforces state, type, role, creator and offline', () => {
  const actions = (status, type, role, extra = {}) => itpActions(itp({ status, type }), {
    role, userId: 'user-other', offline: false, ...extra,
  });
  assert.deepEqual(actions('planned', 'hold', 'owner'), ['ready']);
  assert.deepEqual(actions('planned', 'witness', 'site_manager'), ['ready']);
  assert.deepEqual(actions('ready', 'hold', 'owner'), ['verified', 'rejected']);
  assert.deepEqual(actions('ready', 'witness', 'owner'), ['notified', 'verified', 'rejected', 'waived']);
  assert.deepEqual(actions('verified', 'hold', 'owner'), ['released']);
  assert.deepEqual(actions('verified', 'witness', 'owner'), ['released']);
  for (const status of ['released', 'rejected']) {
    for (const type of ['hold', 'witness']) {
      assert.deepEqual(actions(status, type, 'owner'), [], `${status} ${type}`);
    }
  }
  for (const role of ['supervisor', 'hse', 'quality', 'pm', 'contractor_admin', 'worker', 'viewer', 'verifier']) {
    assert.deepEqual(actions('planned', 'hold', role), [], role);
    assert.deepEqual(actions('ready', 'hold', role), ['verified', 'rejected'], role);
    assert.deepEqual(actions('ready', 'witness', role), ['verified', 'rejected', 'waived'], role);
    assert.deepEqual(actions('verified', 'hold', role), ['released'], role);
  }
  // The creator can still mark ready or notify when their role can write,
  // but never sees verify/reject/release/waive.
  assert.deepEqual(actions('planned', 'hold', 'editor', { userId: 'user-creator' }), ['ready']);
  assert.deepEqual(actions('ready', 'hold', 'owner', { userId: 'user-creator' }), []);
  assert.deepEqual(actions('ready', 'witness', 'editor', { userId: 'user-creator' }), ['notified']);
  assert.deepEqual(actions('verified', 'hold', 'owner', { userId: 'user-creator' }), []);
  // Demo and unknown roles see no action; neither does any offline user.
  for (const role of ['demo_user', undefined, '', 'guest']) {
    assert.deepEqual(actions('planned', 'hold', role), [], String(role));
    assert.deepEqual(actions('ready', 'witness', role), [], String(role));
    assert.deepEqual(actions('verified', 'hold', role), [], String(role));
  }
  assert.deepEqual(actions('ready', 'witness', 'owner', { offline: true }), []);
  assert.equal(itpCanWrite('owner'), true);
  assert.equal(itpCanWrite('demo_user'), false);
  assert.equal(itpCanWrite('owner', true), false);
  assert.equal(itpCanVerify('viewer'), true);
  assert.equal(itpCanVerify('demo_user'), false);
  assert.equal(itpCanVerify('worker', true), false);
});

test('detail renders only the allowed action forms with required reasons and version', () => {
  const html = itpDetailMarkup(itp({ status: 'ready', type: 'witness', version: 7 }), context('owner'));
  const forms = [...html.matchAll(/data-itp-form="event"/g)].length;
  assert.equal(forms, 4);
  assert.deepEqual([...html.matchAll(/name="event" value="([^"]+)"/g)].map(match => match[1]),
    ['notified', 'verified', 'rejected', 'waived']);
  for (const tag of html.match(/<form[^>]*>/g) ?? []) assert.match(tag, /data-version="7"/);
  assert.equal(/data-command="itp-edit"/.test(moduleSource), false);
  assert.equal(/data-itp-form="edit"/.test(moduleSource), false);

  const rejectedForm = html.slice(html.indexOf('name="event" value="rejected"'));
  assert.match(rejectedForm, /name="note"[^>]*required minlength="3"/);
  assert.match(rejectedForm, /class="danger"/);
  assert.match(html, /assenza concordata/);
  const verifiedForm = html.slice(html.indexOf('name="event" value="verified"'),
    html.indexOf('name="event" value="rejected"'));
  assert.equal(/required minlength/.test(verifiedForm), false);

  const holdReady = itpDetailMarkup(itp({ status: 'ready', type: 'hold' }), context('owner'));
  assert.equal(holdReady.includes('value="waived"'), false);
  assert.ok(holdReady.includes(t('itpVerifyHint')));
  assert.equal(holdReady.includes(t('itpVerifyHintWitness')), false);
  const witnessReady = itpDetailMarkup(itp({ status: 'ready', type: 'witness' }), context('owner'));
  assert.match(witnessReady, /value="waived"/);
  assert.ok(witnessReady.includes(t('itpVerifyHintWitness')));
  assert.equal(witnessReady.includes(t('itpVerifyHint')), false);
  const planned = itpDetailMarkup(itp({ status: 'planned' }), context('owner'));
  assert.match(planned, /data-itp-form="event"/);
  assert.match(planned, /name="event" value="ready"/);
  assert.equal(planned.includes('value="verified"'), false);
  const verified = itpDetailMarkup(itp({ status: 'verified' }), context('owner'));
  assert.match(verified, /name="event" value="released"/);
  assert.equal(verified.includes('value="verified"'), false);

  const creator = itpDetailMarkup(itp({ status: 'ready', type: 'hold' }), context('owner', { userId: 'user-creator' }));
  assert.equal(/<form/.test(creator), false);
  assert.match(creator, /Sei il creatore di questo punto/);
  const demo = itpDetailMarkup(itp({ status: 'planned' }), context('demo_user'));
  assert.equal(/<form/.test(demo), false);
  const offline = itpDetailMarkup(itp({ status: 'ready' }), context('owner', { offline: true }));
  assert.equal(/<form/.test(offline), false);
});

test('ITP errors translate 403/409/404 and validation without the generic forbidden collapse', () => {
  const error = (status, code) => Object.assign(new Error('Synthetic error'), { status, code });
  const translate = value => itpErrorMessage(value, t, {
    verifyFamily: value?.verifyFamily,
  });
  const cases = [
    [error(409, 'ITP_POINT_CONFLICT'), 'itpErrorConflict'],
    [error(409, 'ITP_POINT_TRANSITION'), 'itpErrorTransition'],
    [error(409, 'ITP_POINT_LOCKED'), 'itpErrorLocked'],
    [error(409, 'ITP_POINT_LINK_IMMUTABLE'), 'itpErrorLinkImmutable'],
    [error(409, 'ITP_POINT_LINK_HAS_WIRS'), 'itpErrorLinkHasWirs'],
    [error(403, 'ITP_POINT_CREATOR_EXCLUDED'), 'itpErrorCreatorExcluded'],
    [error(404, 'ITP_POINT_NOT_FOUND'), 'itpErrorNotFound'],
    [error(404, 'ITP_POINT_PROGRESS_ITEM_NOT_FOUND'), 'itpErrorProgressItem'],
    [error(404, 'ITP_POINT_PLACE_NOT_FOUND'), 'itpErrorReference'],
    [error(404, 'ITP_POINT_REVISION_NOT_FOUND'), 'itpErrorReference'],
    [error(409, 'ITP_HOLD_WIR_REQUIRED'), 'itpErrorHoldWirRequired'],
    [error(400, 'VALIDATION_ERROR'), 'invalidData'],
  ];
  for (const [failure, key] of cases) assert.equal(translate(failure), t(key), failure.code);
  assert.equal(itpErrorMessage(error(403, 'FORBIDDEN'), t, { verifyFamily: true }), t('itpErrorVerifyForbidden'));
  assert.notEqual(t('itpErrorVerifyForbidden'), t('forbidden'));
  assert.equal(itpErrorMessage(error(403, 'FORBIDDEN'), t), t('forbidden'));
  assert.equal(itpErrorMessage(new Error('itpReasonRequired'), t), t('itpReasonRequired'));
  assert.equal(itpErrorMessage(new Error('Failed to fetch'), t), t('apiError'));
  for (const key of ['itpErrorConflict', 'itpErrorTransition', 'itpErrorCreatorExcluded',
    'itpErrorVerifyForbidden', 'itpErrorLocked', 'itpErrorLinkImmutable', 'itpErrorNotFound',
    'itpErrorProgressItem', 'itpErrorReference', 'itpErrorHoldWirRequired', 'itpErrorLinkHasWirs']) {
    assert.match(appSource, new RegExp(`ITP_POINT_|ITP_HOLD_WIR_REQUIRED|itpError|itpErrorMessage`), key);
  }
  for (const code of ['ITP_POINT_CONFLICT', 'ITP_POINT_TRANSITION', 'ITP_POINT_LOCKED',
    'ITP_POINT_LINK_IMMUTABLE', 'ITP_POINT_LINK_HAS_WIRS', 'ITP_POINT_CREATOR_EXCLUDED',
    'ITP_POINT_NOT_FOUND', 'ITP_POINT_PROGRESS_ITEM_NOT_FOUND', 'ITP_POINT_PLACE_NOT_FOUND',
    'ITP_POINT_REVISION_NOT_FOUND', 'ITP_HOLD_WIR_REQUIRED']) {
    assert.ok(appSource.includes(`${code}:`), code);
  }
  // The generic 409 conflict reloader must not swallow the hold evidence gate.
  const submit = submit2();
  assert.doesNotMatch(submit, /ITP_HOLD_WIR_REQUIRED/);
  assert.ok(appSource.includes("'itp-wir-open': () => { void showWirDetail(id); }"));
  assert.ok(appSource.includes("'itp-wir-new': () => { void showWirCreate({ itpPointId: id }); }"));
  assert.match(appSource, /wirCreate: ctx\.wirCreate === undefined \? moduleVisible\('wirs'\)/);
});

test('create form covers the minimum contract and progress selection fallback', () => {
  const withProgress = itpCreateFormMarkup(context('owner'));
  assert.match(withProgress, /id="itp-create-form"/);
  assert.match(withProgress, /data-itp-form="create"/);
  assert.match(withProgress, /name="code"[^>]*required maxlength="120"/);
  assert.match(withProgress, /name="type" required data-itp-type/);
  assert.match(withProgress, /name="title"[^>]*required maxlength="300"/);
  assert.match(withProgress, /name="acceptance_criteria" rows="4" required maxlength="20000"/);
  assert.match(withProgress, /<select id="itp-progress-item" name="siteProgressItemId" required>/);
  assert.match(withProgress, /<option value="progress-1">Synthetic activity<\/option>/);
  assert.match(withProgress, /value="hold"[^>]*>Hold \(bloccante\)/);
  assert.match(withProgress, /value="witness"[^>]*>Witness \(presenza\)/);
  // The type defaults to hold, so the initial hint under the select is the hold requirement.
  const withProgressHint = withProgress.slice(withProgress.indexOf('data-itp-progress-hint'));
  assert.ok(withProgressHint.includes(t('itpProgressItemRequired')));
  assert.equal(withProgressHint.includes(t('itpProgressItemHint')), false);

  const fallback = itpCreateFormMarkup(context('owner', { progressSelectable: false, progressItems: [] }));
  assert.match(fallback, /<input id="itp-progress-item" name="siteProgressItemId" required/);
  assert.match(fallback, /Un hold richiede un’attività collegata/);
  // The shell toggles required and hint when the type changes.
  assert.match(appSource, /control\.required = hold/);
  assert.match(appSource, /data-itp-progress-placeholder/);
  assert.match(appSource, /itpProgressItemNone/);
  // Creation sends only the minimum fields; place/revision stay out of this slice.
  const submit = appSource.slice(appSource.indexOf('async function submitItpForm('),
    appSource.indexOf('function auditEntityType()'));
  assert.match(submit, /acceptanceCriteria: data\.acceptance_criteria/);
  assert.match(submit, /siteProgressItemId: linked \|\| null/);
  assert.equal(/placeId:|documentRevisionId:/.test(submit), false);
  assert.match(submit, /type === 'hold' && !linked/);
  assert.match(submit, /itpProgressItemRequired/);
});

test('the shell wires ITP as the first Assurance register, online-only and without a write queue', () => {
  assert.equal(initialView({ width: 1280, hash: '#itp' }), 'itp');
  assert.equal(NAV_ITEMS.includes('itp'), true);
  assert.equal(navLabel('itp'), 'itp');
  const assurance = navHubs({ quality: true }).find(hub => hub.id === 'assurance').items;
  assert.deepEqual(assurance.slice(0, 3), ['itp', 'wirs', 'quality']);
  assert.deepEqual(visibleModules(['itp'], { quality: true }), ['itp']);
  assert.deepEqual(visibleModules(['itp'], { quality: 0 }), []);
  assert.deepEqual(visibleModules(['itp'], {}), []);
  // Mobile «Altro» reaches ITP through Assurance, keeping the primary bar intact.
  const more = renderMoreMenu({ modules: { quality: true }, icon: key => `<i>${key}</i>`, t });
  assert.match(more, /href="#wirs"/);
  assert.match(more, /data-hub="assurance"[\s\S]*href="#itp"[\s\S]*href="#quality"/);

  const renderer = appSource.slice(appSource.indexOf('function renderItp()'),
    appSource.indexOf('async function showItpCreate('));
  assert.ok(renderer.length > 0);
  assert.match(renderer, /if \(view !== 'itp' \|\| !moduleVisible\('itp'\)\) return;/);
  assert.match(renderer, /offline \|\| !navigator\.onLine/);
  assert.match(renderer, /empty\('coreOnlineOnly', 'coreOnlineHint'\)/);
  assert.ok(renderer.indexOf('moduleVisible') < renderer.indexOf('loadItpPoints'));
  assert.match(renderer, /writable \? button\('itpNew', 'itp-new', '', 'primary'\) : ''/);
  assert.match(appSource, /\{ today: renderToday,[^\n]*itp: renderItp,/);
  assert.match(appSource, /itp: 'moduli\/qualita\/'/);
  assert.match(appSource, /'client_messages', 'wirs', 'itp'\]\.includes\(module\)/);
  assert.match(appSource, /data-itp-form/);
  assert.match(appSource, /submitItpForm/);
  assert.match(appSource, /itpErrorMessage\(error, t/);
  assert.match(appSource, /itpFilters\[event\.target\.dataset\.itpFilter\]/);
  assert.match(appSource, /itpFilters = \{ status: '', type: '' \}/);

  const selectSite = appSource.slice(appSource.indexOf('function selectSite(id)'),
    appSource.indexOf('function showModal('));
  assert.match(selectSite, /itpCache\.clear\(\); itpLoading\.clear\(\)/);
  assert.match(selectSite, /itpReferenceCache\.clear\(\)/);
  const clearSession = appSource.slice(appSource.indexOf('function clearSession('),
    appSource.indexOf('// Counts pending 401 invalidations'));
  assert.match(clearSession, /itpCache\.clear\(\); itpLoading\.clear\(\)/);
  assert.match(clearSession, /itpReferenceCache\.clear\(\)/);
  // No offline queue, no storage key and no PATCH wiring for ITP.
  assert.doesNotMatch(renderer + submit2(), /addOp|queueOp|enqueue|localStorage|sessionStorage/);
  assert.doesNotMatch(appSource, /updateQualityItpPoint/);
  // A stale version reloads the detail and never retries automatically.
  const submit = submit2();
  assert.match(submit, /error\.status === 409/);
  assert.match(submit, /freshApi\.getQualityItpPoint\(id\)/);
  assert.match(submit, /itpConflictReloaded/);
  assert.match(submit, /error\.status === 404 && error\.code === 'ITP_POINT_NOT_FOUND'/);
  assert.doesNotMatch(submit, /retry|addOp|queueOp|enqueue/);
  // ITP detail modals opt into title focus so facts and the 409 banner stay visible.
  const openDetail = appSource.slice(appSource.indexOf('async function openItpDetail('),
    appSource.indexOf('async function showItpDetail('));
  const showDetail = appSource.slice(appSource.indexOf('async function showItpDetail('),
    appSource.indexOf('async function submitItpForm('));
  assert.match(openDetail, /\{ detail: true \}/);
  assert.match(showDetail, /\{ detail: true \}/);
});

function submit2() {
  return appSource.slice(appSource.indexOf('async function submitItpForm('),
    appSource.indexOf('function auditEntityType()'));
}

test('the service worker, browser allowlists and styles ship the ITP module', () => {
  assert.match(swSource, /'\.\/quality-itp-ui\.mjs'/);
  assert.match(swSource, /const VERSION = 'siteassistant-v15-141';/);
  const swVersion = Number(/const VERSION = 'siteassistant-v15-(\d+)'/.exec(swSource)?.[1]);
  assert.ok(swVersion > 131, `cache version ${swVersion}`);
  assert.match(browserC03, /'quality-itp-ui\.mjs'/);
  assert.match(browserQuality, /'quality-itp-ui\.mjs'/);
  const badgeReset = cssSource.indexOf('.badge { background: var(--surface-2); color: var(--ink-2); border-color: var(--rule); }');
  assert.ok(badgeReset >= 0);
  for (const selector of ['.badge.itp-status-planned', '.badge.itp-status-ready', '.badge.itp-status-verified',
    '.badge.itp-status-released', '.badge.itp-status-rejected', '.badge.itp-type-hold', '.badge.itp-type-witness']) {
    const at = cssSource.indexOf(selector);
    assert.ok(at > badgeReset, `${selector} must follow the .badge reset`);
    const body = cssSource.slice(at, cssSource.indexOf('}', at));
    assert.doesNotMatch(body, /#[0-9a-f]{3,8}/i, `${selector} must use tokens`);
    assert.match(body, /var\(--/);
  }
  assert.doesNotMatch(cssSource, /(^|\n)\.itp-status-planned\s*\{/, 'legacy unqualified ITP badge rule removed');
});

test('the ITP module stays pure and DOM-free', () => {
  assert.doesNotMatch(moduleSource, /\bdocument\./);
  assert.doesNotMatch(moduleSource, /\bwindow\./);
  assert.doesNotMatch(moduleSource, /\bfetch\(/);
  assert.doesNotMatch(moduleSource, /\blocalStorage|\bsessionStorage/);
  assert.match(moduleSource, /export function itpDetailMarkup/);
  assert.match(moduleSource, /export function itpErrorMessage/);
});

// A pure helper of the shell, evaluated on its own: app.mjs needs a DOM, so the
// function source is read from the file and compiled without its module scope.
function shellFunction(name) {
  const start = appSource.indexOf(`function ${name}(`);
  assert.ok(start >= 0, `${name} is missing from app/app.mjs`);
  const end = appSource.indexOf('\n}\n', start);
  return new Function(`${appSource.slice(start, end + 2)}; return ${name};`)();
}

test('a deviation link names the linked record and never prints its identifier', () => {
  const deviationLinkLabel = shellFunction('deviationLinkLabel');
  const taskId = '11111111-1111-4111-8111-111111111111';
  const itemId = '22222222-2222-4222-8222-222222222222';
  const sources = {
    tasks: [{ id: taskId, title: 'Synthetic task' }],
    progress: [{ id: itemId, description: 'Synthetic activity', wbsCode: 'WBS 1.2' }],
    diary: [{ id: 'diary-1', date: '2026-01-08', shift: 'day' }],
    workDays: [{ id: 'work-day-1', operationalDate: '2026-01-07', shift: 'night' }],
    t: key => messages.it[key] ?? key,
    dateLabel: value => String(value),
  };
  assert.deepEqual(deviationLinkLabel({ entityType: 'task', entityId: taskId }, sources),
    { typeKey: 'tasks', text: 'Synthetic task' });
  assert.deepEqual(deviationLinkLabel({ entityType: 'site_progress_item', entityId: itemId }, sources),
    { typeKey: 'coreProgressItem', text: 'Synthetic activity · WBS 1.2' });
  assert.deepEqual(deviationLinkLabel({ entity_type: 'diary', entity_id: 'diary-1' }, sources),
    { typeKey: 'diary', text: '2026-01-08 · Turno diurno' });
  // A work day is named by day and shift, never by its employee.
  assert.deepEqual(deviationLinkLabel({ entityType: 'work_day', entityId: 'work-day-1' }, sources),
    { typeKey: 'coreReference', text: '2026-01-07 · Turno notturno' });
  // Nothing loaded: the type and a short reference, never the whole identifier.
  for (const entityType of ['task', 'site_progress_item', 'diary', 'work_day', 'unknown_kind']) {
    const label = deviationLinkLabel({ entityType, entityId: taskId }, {});
    assert.equal(label.text, '11111111…1111', entityType);
    assert.equal(label.text.includes(taskId), false, entityType);
  }
  assert.equal(deviationLinkLabel({ entityType: 'task', entityId: taskId }, {}).typeKey, 'tasks');
  assert.equal(deviationLinkLabel({ entityType: 'unknown_kind', entityId: taskId }, {}).typeKey, 'coreReference');
  // A loaded record without any readable field keeps the short reference, and a
  // record of another list never satisfies the type of the link.
  assert.equal(deviationLinkLabel({ entityType: 'task', entityId: taskId }, { tasks: [{ id: taskId }] }).text, '11111111…1111');
  assert.equal(deviationLinkLabel({ entityType: 'task', entityId: itemId }, sources).text, '22222222…2222');

  // The shell renders the label, keeps the complete identifier in data attributes
  // and looks the records up in the data already loaded for the selected site.
  const detail = appSource.slice(appSource.indexOf('async function showCoreDetail('),
    appSource.indexOf('function showBookingDelete('));
  assert.match(detail, /const \{ typeKey, text \} = deviationLinkLabel\(link, linkSources\);/);
  assert.match(detail, /data-entity-type="\$\{esc\(link\.entityType\)\}" data-entity-id="\$\{esc\(link\.entityId\)\}"/);
  assert.equal(detail.includes('${esc(link.entityId)}</li>'), false);
  assert.equal(/typeLabels/.test(detail), false);
  assert.match(detail, /tasks: siteTasks\(\), progress: coreData\('progress'\), workDays: coreData\('workDays'\)/);
  assert.match(detail, /diary: state\.diary\.filter\(entry => entry\.siteId === selected\)/);
});
