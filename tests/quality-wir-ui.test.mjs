import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

import { messages } from '../app/i18n.mjs';
import { createApi, qualityWirFromApi, qualityWirPayload } from '../app/api.mjs';
import { initialView, navHubs, visibleModules } from '../app/domain.mjs';
import {
  canCancelWir, canCloseWir, canDeleteWirAttachment, canInspectWir, canUploadWirAttachment,
  formatWirInstant, normalizeQualityWir, QUALITY_WIR_LIST_LIMIT, wirCanVerify, wirCanWrite,
  wirCreateFormMarkup, wirDetailMarkup, wirEventKey, wirFiltersMarkup, wirIsReadOnly, wirListMarkup,
  wirMessageKeys, wirNumber, wirOutcomeKey, wirRow, wirStatusKey,
} from '../app/quality-wir-ui.mjs';

const moduleSource = await readFile(new URL('../app/quality-wir-ui.mjs', import.meta.url), 'utf8');
const appSource = await readFile(new URL('../app/app.mjs', import.meta.url), 'utf8');
const swSource = await readFile(new URL('../app/sw.js', import.meta.url), 'utf8');
const browserSource = await readFile(new URL('./browser-c03.cjs', import.meta.url), 'utf8');

const t = key => messages.it[key] ?? key;
const esc = value => String(value ?? '').replace(/[&<>"']/g,
  character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);
const context = (role = 'owner', extra = {}) => ({
  role, userId: 'user-owner', offline: false, t, esc, language: 'it',
  places: [{ id: 'place-1', name: 'Synthetic place' }],
  ncrs: [{ id: 'ncr-1', displayNumber: 'NCR-0001' }],
  ...extra,
});

const attachment = (extra = {}) => ({
  id: 'att-1', filename: 'synthetic.pdf', mime: 'application/pdf', size: 12,
  sha256: 'deadbeef', createdAt: '2026-02-01T09:00:00.000Z', ...extra,
});
const wir = (extra = {}) => ({
  id: 'wir-1', siteId: 'site-1', number: 1, displayNumber: 'WIR-0001', externalReference: null,
  title: 'Synthetic work to inspect', description: 'Synthetic description',
  placeId: 'place-1', assetId: null, documentRevisionId: null, itpPointCode: null, itpPointId: null,
  requestedById: 'user-editor', requestedAt: '2026-02-01T08:00:00.000Z',
  inspectorId: null, inspectedAt: null, outcomeNote: null, qualityNcrId: null,
  supersedesWirId: null, status: 'requested', version: 1,
  createdAt: '2026-02-01T08:00:00.000Z', updatedAt: '2026-02-01T08:00:00.000Z',
  events: [{ id: 'ev-0', event: 'requested', at: '2026-02-01T08:00:00.000Z', version: 1 }],
  attachments: [],
  ...extra,
});
const inspected = (status, extra = {}) => wir({
  status, version: 2, inspectorId: 'user-inspector', inspectedAt: '2026-02-02T09:00:00.000Z',
  outcomeNote: 'Synthetic outcome note', events: [{ id: 'ev-1', event: 'inspected', at: '2026-02-02T09:00:00.000Z', version: 2 }],
  ...extra,
});

test('every WIR i18n key exists in both languages and is not the same string', () => {
  assert.ok(wirMessageKeys.length > 60);
  for (const key of wirMessageKeys) {
    const italian = messages.it[key];
    const english = messages.en[key];
    assert.equal(typeof italian, 'string', `it: ${key}`);
    assert.equal(typeof english, 'string', `en: ${key}`);
    assert.ok(italian.trim().length > 0, `it empty: ${key}`);
    assert.ok(english.trim().length > 0, `en empty: ${key}`);
    assert.notEqual(italian, english, `untranslated: ${key}`);
  }
});

test('the WIR attachment hint describes the accepted families, not only PDF and images', async () => {
  // The copy must follow the server facts: a 10 MiB per-file limit and the
  // client-message document families, with no archives or executables.
  const repositorySource = await readFile(new URL('../server/repository.mjs', import.meta.url), 'utf8');
  assert.match(repositorySource, /export const MAX_CLIENT_MESSAGE_ATTACHMENT_BYTES = 10 \* 1024 \* 1024;/);
  assert.match(repositorySource, /export const MAX_QUALITY_WIR_ATTACHMENT_BYTES = MAX_CLIENT_MESSAGE_ATTACHMENT_BYTES;/);

  for (const [language, hint, invalid] of [
    ['it', messages.it.wirAttachmentHint, messages.it.wirAttachmentInvalid],
    ['en', messages.en.wirAttachmentHint, messages.en.wirAttachmentInvalid],
  ]) {
    for (const text of [hint, invalid]) {
      assert.match(text, /10 MiB/, `${language}: per-file limit`);
      assert.match(text, /PDF/, `${language}: PDF`);
      assert.match(text, /immagin|image/i, `${language}: images`);
      assert.match(text, /CSV\/TSV/, `${language}: CSV and TSV`);
      assert.match(text, /Word\/Excel\/PowerPoint/, `${language}: Office documents`);
      assert.match(text, /OpenDocument/, `${language}: OpenDocument`);
      assert.match(text, /RTF/, `${language}: RTF`);
      assert.match(text, /testo|text/i, `${language}: plain text`);
      assert.doesNotMatch(text, /PDF o immagine|PDF or image/i, `${language}: not PDF/image only`);
    }
  }
});

test('the server WIR error codes are translated and wired in the app', () => {
  const codes = {
    QUALITY_WIR_CONFLICT: 'wirErrorConflict', QUALITY_WIR_TRANSITION: 'wirErrorTransition',
    QUALITY_WIR_SELF_INSPECT: 'wirErrorSelfInspect', QUALITY_WIR_EVIDENCE_FROZEN: 'wirErrorEvidenceFrozen',
    QUALITY_WIR_NOT_FOUND: 'wirErrorNotFound', QUALITY_WIR_NUMBER_EXISTS: 'wirErrorNumberExists',
    QUALITY_WIR_PLACE_NOT_FOUND: 'wirErrorReference', QUALITY_WIR_ASSET_NOT_FOUND: 'wirErrorReference',
    QUALITY_WIR_REVISION_NOT_FOUND: 'wirErrorReference', QUALITY_WIR_REVISION_NOT_ISSUED: 'wirErrorRevisionNotIssued',
    QUALITY_WIR_SUPERSEDES_NOT_FOUND: 'wirErrorReference', QUALITY_WIR_NCR_INVALID: 'wirErrorReference',
    QUALITY_WIR_ITP_POINT_NOT_FOUND: 'wirErrorItpPointNotFound',
    QUALITY_WIR_ITP_POINT_MISMATCH: 'wirErrorItpPointMismatch',
    QUALITY_WIR_FORBIDDEN: 'wirErrorForbidden',
  };
  for (const [code, key] of Object.entries(codes)) {
    assert.match(appSource, new RegExp(`${code}: '${key}'`), code);
    assert.equal(typeof messages.it[key], 'string', `it: ${key}`);
    assert.equal(typeof messages.en[key], 'string', `en: ${key}`);
    assert.notEqual(messages.it[key], messages.en[key], `untranslated: ${key}`);
  }
  // A refusal is translated, not swallowed: the shared validation and permission
  // messages keep the meaning the rest of the shell gives them.
  assert.match(appSource, /VALIDATION_ERROR: 'invalidData'/);
  assert.match(appSource, /ROLE_FORBIDDEN: 'forbidden'/);
});

test('status, outcome and event labels cover every server value', () => {
  for (const [value, key] of [['requested', 'wirStatusRequested'], ['passed', 'wirStatusPassed'],
    ['failed', 'wirStatusFailed'], ['closed', 'wirStatusClosed'], ['cancelled', 'wirStatusCancelled']]) {
    assert.equal(wirStatusKey(value), key, value);
  }
  assert.equal(wirStatusKey('unheard_of'), 'wirStatusUnknown');
  for (const [value, key] of [['passed', 'wirOutcomePassed'], ['failed', 'wirOutcomeFailed']]) {
    assert.equal(wirOutcomeKey(value), key, value);
  }
  assert.equal(wirOutcomeKey('unheard_of'), 'wirOutcomeUnknown');
  for (const [value, key] of [['requested', 'wirEventRequested'], ['inspected', 'wirEventInspected'],
    ['closed', 'wirEventClosed'], ['cancelled', 'wirEventCancelled']]) {
    assert.equal(wirEventKey(value), key, value);
  }
  assert.equal(wirEventKey('unheard_of'), 'wirEventUnknown');
  // An unknown state still reads as a textual badge instead of an opaque key.
  assert.match(wirRow(wir({ status: 'unheard_of' }), context('viewer')), /Non riconosciuto/);
});

test('the list shows number, title, status, place and request date with filters', () => {
  const html = wirListMarkup([wir({ status: 'passed' })], context('viewer'));
  assert.match(html, /WIR-0001/);
  assert.match(html, /Synthetic work to inspect/);
  assert.match(html, /Synthetic place/);
  assert.match(html, /wir-status-passed/);
  assert.match(html, /Superata/);
  assert.match(html, /data-command="wir-open" data-id="wir-1"/);

  const filters = wirFiltersMarkup({ status: 'failed', placeId: 'place-1' }, context('viewer'));
  assert.match(filters, /data-wir-filter="status"/);
  assert.match(filters, /data-wir-filter="placeId"/);
  assert.match(filters, /value="failed" selected/);
  assert.match(filters, /value="place-1" selected/);
  assert.match(filters, /Tutti gli stati/);
  assert.match(filters, /Tutti i luoghi/);
  for (const status of ['requested', 'passed', 'failed', 'closed', 'cancelled']) {
    assert.match(filters, new RegExp(`value="${status}"`), status);
  }
});

test('list rows escape every user value, including hostile strings', () => {
  const row = wir({
    displayNumber: '<b>WIR-0001</b>', title: '<img src=x onerror=alert(1)>', status: 'requested',
    placeId: 'place-1',
  });
  const html = wirListMarkup([row], context('viewer', { places: [{ id: 'place-1', name: '<script>alert(1)</script>' }] }));
  assert.match(html, /&lt;b&gt;WIR-0001&lt;\/b&gt;/);
  assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt;/);
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.doesNotMatch(html, /<img src=x/);
  assert.doesNotMatch(html, /<script>/);
});

test('an empty register states the empty condition instead of an empty table', () => {
  const html = wirListMarkup([], context('viewer'));
  assert.match(html, /Nessuna WIR per questo cantiere/);
  assert.doesNotMatch(html, /<table/);
  assert.equal(QUALITY_WIR_LIST_LIMIT, 500);
  const page = Array.from({ length: QUALITY_WIR_LIST_LIMIT }, (_, index) =>
    wir({ id: `wir-${index}`, title: `Synthetic ${index}` }));
  assert.match(wirListMarkup(page, context('viewer')),
    new RegExp(`al massimo ${QUALITY_WIR_LIST_LIMIT} WIR`));
});

test('the action rules follow the server state machine', () => {
  assert.equal(canInspectWir(wir()), true);
  assert.equal(canCancelWir(wir()), true);
  assert.equal(canCloseWir(wir()), false);
  assert.equal(canUploadWirAttachment(wir()), true);
  assert.equal(canDeleteWirAttachment(wir()), true);
  assert.equal(wirIsReadOnly(wir()), false);

  assert.equal(canInspectWir(inspected('passed')), false);
  assert.equal(canCancelWir(inspected('passed')), false);
  assert.equal(canCloseWir(inspected('passed')), true);
  assert.equal(canUploadWirAttachment(inspected('passed')), false);
  assert.equal(canDeleteWirAttachment(inspected('passed')), false);
  assert.equal(wirIsReadOnly(inspected('passed')), true);

  for (const status of ['failed', 'closed', 'cancelled']) {
    const record = inspected(status);
    assert.equal(canInspectWir(record), false, status);
    assert.equal(canCancelWir(record), false, status);
    assert.equal(canCloseWir(record), false, status);
    assert.equal(canUploadWirAttachment(record), false, status);
    assert.equal(wirIsReadOnly(record), true, status);
  }
  assert.equal(normalizeQualityWir(null), null);
});

test('roles: requesting follows the server allowlist, the inspection control reaches every real role', () => {
  for (const role of ['owner', 'editor', 'site_manager']) {
    assert.equal(wirCanWrite(role), true, role);
    assert.equal(wirCanWrite(role, true), false, role);
  }
  for (const role of ['supervisor', 'hse', 'quality', 'pm', 'contractor_admin', 'worker',
    'viewer', 'verifier']) {
    assert.equal(wirCanWrite(role), false, role);
    assert.equal(wirCanVerify(role), true, role);
    assert.equal(wirCanVerify(role, true), false, role);
  }
  // The demo role is simulated: it is not a requester and not a verifier.
  for (const role of ['demo_user', undefined, '']) {
    assert.equal(wirCanWrite(role), false, String(role));
    assert.equal(wirCanVerify(role), false, String(role));
  }
  // A viewer may hold the S1 verify grant, so the inspection control is offered
  // to it; the server decides and a denial is translated.
  const viewer = wirDetailMarkup(wir(), context('viewer', { userId: 'user-viewer' }));
  assert.match(viewer, /data-wir-form="inspect"/);
  assert.equal(viewer.includes('data-wir-form="cancel"'), false);
});

test('the detail offers each action only while the state allows it and sends the version read', () => {
  const requested = wirDetailMarkup(wir({ version: 7 }), context('owner'));
  assert.match(requested, /data-wir-form="inspect"/);
  assert.match(requested, /data-wir-form="cancel"/);
  assert.match(requested, /data-wir-form="attachment"/);
  assert.equal(requested.includes('data-wir-form="close"'), false);
  assert.match(requested, /data-version="7"/);
  // Every versioned form carries the version that was read: the attachment route
  // is not versioned by the server, so it carries no version at all.
  for (const tag of requested.match(/<form[^>]*>/g) ?? []) {
    if (!tag.includes('data-wir-form=') || tag.includes('data-wir-form="attachment"')) continue;
    assert.match(tag, /data-version="7"/, tag);
  }
  assert.equal(/data-wir-form="attachment"[^>]*data-version/.test(requested), false);

  const passed = wirDetailMarkup(inspected('passed'), context('owner'));
  assert.match(passed, /data-wir-form="close"/);
  assert.equal(passed.includes('data-wir-form="inspect"'), false);
  assert.equal(passed.includes('data-wir-form="cancel"'), false);

  for (const status of ['failed', 'closed', 'cancelled']) {
    const html = wirDetailMarkup(inspected(status), context('owner'));
    assert.equal(html.includes('data-wir-form="inspect"'), false, status);
    assert.equal(html.includes('data-wir-form="close"'), false, status);
    assert.equal(html.includes('data-wir-form="cancel"'), false, status);
    assert.equal(html.includes('data-wir-form="attachment"'), false, status);
    assert.match(html, /Sola lettura/, status);
  }
  // The server exposes no edit of a WIR, so the interface never renders one.
  assert.equal(/data-wir-form="edit"/.test(moduleSource), false);
  assert.equal(/data-command="wir-edit"/.test(moduleSource), false);
});

test('the inspection form requires an outcome and a note, and a failure needs its reason', () => {
  const html = wirDetailMarkup(wir(), context('owner', { userId: 'user-other' }));
  assert.match(html, /<input type="radio" name="outcome" value="passed"[\s\S]*?data-wir-outcome required/);
  assert.match(html, /<input type="radio" name="outcome" value="failed"[\s\S]*?data-wir-outcome required/);
  assert.match(html, /<textarea id="wir-inspection-note" name="note" rows="3" required/);
  assert.match(html, /Esito/);
  assert.match(html, /Superata/);
  assert.match(html, /Non superata/);

  const submit = appSource.slice(appSource.indexOf('async function submitWirForm('),
    appSource.indexOf('function auditEntityType()'));
  assert.ok(submit.length > 0);
  assert.match(submit, /if \(outcome !== 'passed' && outcome !== 'failed'\) throw new Error\('wirOutcomeRequired'\)/);
  assert.match(submit, /if \(!note\) throw new Error\('wirInspectionNoteRequired'\)/);
  assert.match(submit, /outcome === 'failed' && note\.length < 3/);
  assert.match(submit, /wirFailureNoteRequired/);
});

test('the failed inspection offers the NCR select fed by the site list', () => {
  const html = wirDetailMarkup(wir(), context('owner', { userId: 'user-other' }));
  assert.match(html, /data-wir-ncr-field hidden/);
  assert.match(html, /<select id="wir-ncr" name="qualityNcrId" disabled>/);
  assert.match(html, /<option value="ncr-1">NCR-0001<\/option>/);
  assert.match(html, /Nessuna non conformità/);
  // The view enables the select only when the failure radio is chosen, so a
  // passed inspection never carries a stray link.
  assert.match(appSource, /event\.target\.hasAttribute\('data-wir-outcome'\)/);
  assert.match(appSource, /field\.hidden = !failed/);
  assert.match(appSource, /select\.disabled = !failed/);
  // The link is submitted only with a failure, exactly like the server admits it.
  const submit = appSource.slice(appSource.indexOf('async function submitWirForm('),
    appSource.indexOf('function auditEntityType()'));
  assert.match(submit, /outcome === 'failed' \? String\(data\.qualityNcrId/);
});

test('self-inspection is not hidden by role: the server 409 is translated', () => {
  const self = wirDetailMarkup(wir({ requestedById: 'user-owner' }), context('owner', { userId: 'user-owner' }));
  // The control stays: the rule is the server's, the message is the interface's.
  assert.match(self, /data-wir-form="inspect"/);
  assert.match(self, /Hai richiesto questa WIR/);
  assert.match(appSource, /QUALITY_WIR_SELF_INSPECT: 'wirErrorSelfInspect'/);
  assert.notEqual(messages.it.wirErrorSelfInspect, messages.en.wirErrorSelfInspect);
  assert.match(messages.it.wirErrorSelfInspect, /non può ispezionarla/);
});

test('a stale version reloads the detail instead of retrying the write', () => {
  const submit = appSource.slice(appSource.indexOf('async function submitWirForm('),
    appSource.indexOf('function auditEntityType()'));
  assert.match(submit, /error\.status === 409/);
  assert.match(submit, /freshApi\.getQualityWir\(id\)\.catch\(\(\) => null\)/);
  assert.match(submit, /error\.code === 'QUALITY_WIR_CONFLICT'/);
  assert.match(submit, /wirsConflictReloaded/);
  // A stale version is a reload message, never a silent second write.
  assert.doesNotMatch(submit, /retry|addOp|queueOp|enqueue/i);
});

test('attachments are multiple, editable only while requested and frozen afterwards', () => {
  const requested = wirDetailMarkup(wir({ attachments: [attachment()] }), context('owner'));
  assert.match(requested, /<input id="wir-attachment-file" type="file" name="files" multiple required>/);
  assert.match(requested, /data-command="wir-attachment-delete"/);
  assert.match(requested, /data-command="wir-attachment-download"/);
  assert.equal(requested.includes('congelati'), false);

  const passed = wirDetailMarkup(inspected('passed', { attachments: [attachment()] }), context('owner'));
  assert.equal(passed.includes('data-wir-form="attachment"'), false);
  assert.equal(passed.includes('data-command="wir-attachment-delete"'), false);
  assert.match(passed, /data-command="wir-attachment-download"/);
  assert.match(passed, /congelati/);

  // One upload per file, in order, and a refusal is translated.
  const submit = appSource.slice(appSource.indexOf('async function submitWirForm('),
    appSource.indexOf('function auditEntityType()'));
  assert.match(submit, /input\.files/);
  assert.match(submit, /for \(const file of files\)/);
  assert.match(submit, /wirAttachmentInvalid/);
});

test('nothing writes offline: the detail is read only and the view queues no operation', () => {
  assert.equal(wirCanWrite('owner', true), false);
  assert.equal(wirCanVerify('owner', true), false);
  const offline = wirDetailMarkup(wir(), context('owner', { offline: true }));
  assert.equal(/<form/.test(offline), false);
  assert.match(offline, /Sola lettura/);

  const start = appSource.indexOf('function renderWirs()');
  const end = appSource.indexOf('async function showWirCreate(', start);
  assert.ok(start >= 0 && end > start);
  const renderer = appSource.slice(start, end);
  assert.match(renderer, /if \(view !== 'wirs' \|\| !moduleVisible\('wirs'\)\) return;/);
  assert.match(renderer, /offline \|\| !navigator\.onLine/);
  assert.ok(renderer.indexOf('moduleVisible') < renderer.indexOf('loadWirs'));
  const submit = appSource.slice(appSource.indexOf('async function submitWirForm('),
    appSource.indexOf('function auditEntityType()'));
  assert.doesNotMatch(submit, /addOp|queueOp|enqueue/);
});

test('the create form asks for the mandatory place and the contract fields', () => {
  const withPlaces = wirCreateFormMarkup(context('owner'));
  assert.match(withPlaces, /id="wir-create-form"/);
  assert.match(withPlaces, /data-wir-form="create"/);
  assert.match(withPlaces, /name="title"[^>]*required/);
  assert.match(withPlaces, /name="description"[^>]*required/);
  assert.match(withPlaces, /<select id="wir-place" name="placeId" required>/);
  assert.match(withPlaces, /<option value="place-1">Synthetic place<\/option>/);
  assert.match(withPlaces, /name="assetId"/);
  assert.match(withPlaces, /name="documentRevisionId"/);
  assert.match(withPlaces, /name="itpPointCode"/);
  assert.match(withPlaces, /name="externalReference"/);
  assert.match(withPlaces, /name="supersedesWirId"/);

  // Without a place list the identifier is typed, never guessed.
  const withoutPlaces = wirCreateFormMarkup(context('owner', { places: [] }));
  assert.match(withoutPlaces, /<input id="wir-place" name="placeId" required/);

  const withItp = wirCreateFormMarkup(context('owner', {
    itpPoints: [{ id: 'itp-1', code: 'ITP-001', title: 'Synthetic foundation hold' }],
  }));
  assert.match(withItp, /<select id="wir-itp" name="itpPointId">/);
  assert.match(withItp, /<option value="">Scegli un punto ITP del cantiere<\/option>/);
  assert.match(withItp, /<option value="itp-1">ITP-001 · Synthetic foundation hold<\/option>/);
  assert.match(withItp, /Collega la WIR al punto ITP/);
  assert.equal(withItp.includes('name="itpPointCode"'), false);

  const fromItp = wirCreateFormMarkup(context('owner', {
    itpPoints: [{ id: 'itp-1', code: 'ITP-001', title: 'Synthetic foundation hold' }],
    prefill: {
      itpPointId: 'itp-1', title: 'Prefilled <title>', description: 'Prefilled <description>',
      placeId: 'place-1', documentRevisionId: 'rev-1',
    },
  }));
  assert.match(fromItp, /data-itp-point="itp-1"/);
  assert.match(fromItp, /<input id="wir-itp" type="hidden" name="itpPointId" value="itp-1">/);
  assert.match(fromItp, /<input id="wir-itp-display" value="ITP-001 · Synthetic foundation hold" readonly aria-readonly="true">/);
  assert.match(fromItp, /Punto ITP selezionato dal dettaglio/);
  assert.equal(fromItp.includes('<select id="wir-itp"'), false);
  assert.match(fromItp, /name="title"[^>]*value="Prefilled &lt;title&gt;"/);
  assert.match(fromItp, />Prefilled &lt;description&gt;<\/textarea>/);
  assert.match(fromItp, /<option value="place-1" selected>Synthetic place<\/option>/);
  assert.match(fromItp, /name="documentRevisionId"[^>]*value="rev-1"/);
});

test('detail markup escapes every user value and shows the timeline and the attachments', () => {
  const row = wir({
    status: 'failed', title: '<svg onload=alert(1)>', description: '<script>alert(1)</script>',
    outcomeNote: '<b>note</b>', externalReference: '"><b>x</b>',
    attachments: [attachment({ filename: '<script>x</script>.pdf' })],
    events: [{ id: 'ev-1', event: 'inspected', at: '2026-02-02T09:00:00.000Z', note: '<u>event</u>' }],
  });
  const html = wirDetailMarkup(row, context('viewer'));
  for (const fragment of ['<svg onload', '<script>', '<b>note', '<u>']) {
    assert.equal(html.includes(fragment), false, fragment);
  }
  assert.match(html, /&lt;svg onload=alert\(1\)&gt;/);
  assert.match(html, /&lt;u&gt;event&lt;\/u&gt;/);
  assert.match(html, /Cronologia/);
  assert.match(html, /Allegati/);
});

test('api client sends the documented paths, methods and snake_case bodies', async () => {
  const calls = [];
  const reply = value => ({ status: 200, ok: true, headers: { get: () => null }, json: async () => value });
  const api = createApi({
    baseUrl: 'https://api.example.invalid',
    fetchImpl: async (url, options) => {
      calls.push({ url, options });
      if (options?.method === 'POST') return reply({ id: 'wir-1', site_id: 'site-1', version: 2 });
      if (options?.method === 'DELETE') return reply({});
      return reply([{ id: 'wir-1', site_id: 'site-1', display_number: 'WIR-0001', version: 1 }]);
    },
  });
  const list = await api.listQualityWirs('site-1', { status: 'requested', placeId: 'place-1' });
  assert.equal(calls.at(-1).url,
    'https://api.example.invalid/api/quality/wirs?site_id=site-1&status=requested&place_id=place-1&limit=500');
  assert.equal(calls.at(-1).options.method, undefined);
  assert.equal(list[0].siteId, 'site-1');
  assert.equal(list[0].displayNumber, 'WIR-0001');

  await api.createQualityWir({
    siteId: 'site-1', title: 'Title', description: 'Description', placeId: 'place-1',
    assetId: null, documentRevisionId: null, itpPointCode: 'ITP-3', itpPointId: 'itp-1',
    externalReference: 'EXT-1', supersedesWirId: null,
  });
  assert.equal(calls.at(-1).url, 'https://api.example.invalid/api/quality/wirs');
  assert.equal(calls.at(-1).options.method, 'POST');
  assert.deepEqual(JSON.parse(calls.at(-1).options.body), {
    site_id: 'site-1', title: 'Title', description: 'Description', place_id: 'place-1',
    asset_id: null, document_revision_id: null, itp_point_code: 'ITP-3', itp_point_id: 'itp-1',
    external_reference: 'EXT-1', supersedes_wir_id: null,
  });

  await api.getQualityWir('wir-1');
  assert.equal(calls.at(-1).url, 'https://api.example.invalid/api/quality/wirs/wir-1');

  await api.recordQualityWirEvent('wir-1', {
    event: 'inspected', version: 2, outcome: 'failed', note: 'Reason', qualityNcrId: 'ncr-1',
  });
  assert.equal(calls.at(-1).url, 'https://api.example.invalid/api/quality/wirs/wir-1/events');
  assert.deepEqual(JSON.parse(calls.at(-1).options.body), {
    event: 'inspected', outcome: 'failed', note: 'Reason', quality_ncr_id: 'ncr-1', version: 2,
  });

  await api.uploadQualityWirAttachment('wir-1', {
    filename: 'synthetic.pdf', content_type: 'application/pdf', data_base64: 'AA==',
  });
  assert.equal(calls.at(-1).url, 'https://api.example.invalid/api/quality/wirs/wir-1/attachment');
  assert.deepEqual(JSON.parse(calls.at(-1).options.body),
    { filename: 'synthetic.pdf', content_type: 'application/pdf', data_base64: 'AA==' });

  assert.equal(api.qualityWirAttachmentUrl('wir-1', 'att-1'),
    'https://api.example.invalid/api/quality/wirs/wir-1/attachments/att-1');
  await api.deleteQualityWirAttachment('wir-1', 'att-1');
  assert.equal(calls.at(-1).url, 'https://api.example.invalid/api/quality/wirs/wir-1/attachments/att-1');
  assert.equal(calls.at(-1).options.method, 'DELETE');
});

test('the api mapper rebuilds the events and the attachments', () => {
  const mapped = qualityWirFromApi({
    id: 'wir-1', site_id: 'site-1', display_number: 'WIR-0001', requested_by_id: 'user-editor',
    requested_at: '2026-02-01T08:00:00.000Z', itp_point_code: 'ITP-3', itp_point_id: 'itp-1',
    quality_ncr_id: null,
    events: [{ id: 'ev-1', event: 'inspected', actor_id: 'user-inspector', at: '2026-02-02T09:00:00.000Z' }],
    attachments: [{ id: 'att-1', created_at: '2026-02-01T09:00:00.000Z', content_sha256: 'deadbeef' }],
  });
  assert.equal(mapped.siteId, 'site-1');
  assert.equal(mapped.displayNumber, 'WIR-0001');
  assert.equal(mapped.requestedById, 'user-editor');
  assert.equal(mapped.itpPointCode, 'ITP-3');
  assert.equal(mapped.itpPointId, 'itp-1');
  assert.equal(normalizeQualityWir(mapped).itpPointId, 'itp-1');
  assert.equal(mapped.events[0].actorId, 'user-inspector');
  assert.equal(mapped.attachments[0].contentSha256, 'deadbeef');
  assert.equal(normalizeQualityWir(mapped).events[0].actorId, 'user-inspector');
});

test('the payload keeps omitted fields out and never invents a version', () => {
  assert.deepEqual(qualityWirPayload({ version: 2 }), { version: 2 });
  assert.deepEqual(qualityWirPayload({ event: 'closed', version: 3 }), { event: 'closed', version: 3 });
  assert.deepEqual(qualityWirPayload({ place_id: null }), { place_id: null });
  assert.deepEqual(qualityWirPayload({ note: 'x' }), { note: 'x' });
});

test('the WIR entry is gated by the strict quality module', () => {
  assert.equal(initialView({ width: 1440, hash: '#wirs' }), 'wirs');
  const withQuality = navHubs({ quality: true }).flatMap(hub => hub.items);
  assert.ok(withQuality.includes('wirs'));
  // WIR sits at the head of the Assurance hub, right before the NCR register.
  assert.ok(withQuality.indexOf('wirs') < withQuality.indexOf('quality'));
  const without = navHubs({}).flatMap(hub => hub.items);
  assert.equal(without.includes('wirs'), false);
  assert.deepEqual(visibleModules(['wirs'], { quality: 1 }), ['wirs']);
  assert.deepEqual(visibleModules(['wirs'], { quality: false }), []);
  assert.deepEqual(visibleModules(['wirs'], {}), []);
  // The entry is an alias, not a separate grant: the owner still sees it through
  // the quality module and the module-access table does not invent a grant.
  assert.match(appSource, /quality: true/);
  assert.match(appSource, /'client_messages', 'wirs', 'itp'\].includes\(module\)/);
});

test('the shell ships the module, the browser allowlist names it and the version was bumped', () => {
  assert.match(swSource, /'\.\/quality-wir-ui\.mjs'/);
  assert.match(swSource, /const VERSION = 'siteassistant-v15-142';/);
  const swVersion = Number(/const VERSION = 'siteassistant-v15-(\d+)'/.exec(swSource)?.[1]);
  assert.ok(swVersion >= 132, `cache version ${swVersion}`);
  assert.match(browserSource, /'quality-wir-ui\.mjs'/);
});

test('the module stays DOM-free', () => {
  assert.doesNotMatch(moduleSource, /\bdocument\./);
  assert.doesNotMatch(moduleSource, /\bwindow\./);
  assert.doesNotMatch(moduleSource, /\bfetch\(/);
  assert.match(moduleSource, /export function wirDetailMarkup/);
});

test('formatting helpers do not invent an instant', () => {
  assert.equal(formatWirInstant(null), '—');
  assert.equal(formatWirInstant('not-a-date'), '—');
  assert.match(formatWirInstant('2026-02-01T08:00:00.000Z'), /2026/);
  assert.equal(wirNumber(wir({ displayNumber: null, number: 7 })), 'WIR-0007');
  assert.equal(wirNumber(wir({ displayNumber: 'WIR-0042', number: 42 })), 'WIR-0042');
});

test('references refresh and a partial attachment batch stays visible', () => {
  // A WIR refresh must not reuse place or NCR lists cached before another screen changed them.
  assert.match(appSource, /wirPlacesCache\.delete\(selected\)/);
  assert.match(appSource, /wirNcrCache\.delete\(selected\)/);
  assert.match(appSource, /loadWirPlaces\(selected, \{ force: true \}\)/);
  // The whole selection is validated before the first upload.
  const submit = appSource.slice(appSource.indexOf('async function submitWirForm('),
    appSource.indexOf('function auditEntityType()'));
  assert.match(submit, /for \(const file of files\) \{\n        if \(!file\.size/);
  // After a partial failure the stored files are shown and the input is cleared.
  assert.match(submit, /input\.value = ''/);
  assert.match(submit, /openWirDetail\(row, t\('wirAttachmentPartial'\)\)/);
  assert.ok(messages.it.wirAttachmentPartial);
  assert.ok(messages.en.wirAttachmentPartial);
});

test('the detail reloads the NCR list after a refresh empties the cache', () => {
  const start = appSource.indexOf('async function openWirDetail(');
  assert.ok(start > 0);
  const detail = appSource.slice(start, appSource.indexOf('async function showWirDetail(', start));
  assert.match(detail, /if \(row\?\.status === 'requested' && !wirNcrCache\.has\(selected\)\) await loadWirNcrs\(selected\)/);
});

test('switching site resets the site-specific place filter', () => {
  const start = appSource.indexOf('function selectSite(id)');
  assert.ok(start > 0);
  const select = appSource.slice(start, appSource.indexOf('function showModal(', start));
  assert.match(select, /wirFilters = \{ \.\.\.wirFilters, placeId: '' \}/);
});

test('detail resolves references to readable labels and never prints identifiers', () => {
  const uuid = {
    place: '11111111-1111-4111-8111-111111111111',
    asset: '22222222-2222-4222-8222-222222222222',
    revision: '33333333-3333-4333-8333-333333333333',
    requester: '44444444-4444-4444-8444-444444444444',
    inspector: '55555555-5555-4555-8555-555555555555',
    ncr: '66666666-6666-4666-8666-666666666666',
    supersedes: '77777777-7777-4777-8777-777777777777',
    itp: '88888888-8888-4888-8888-888888888888',
  };
  const row = wir({
    status: 'failed', placeId: uuid.place, assetId: uuid.asset, documentRevisionId: uuid.revision,
    requestedById: uuid.requester, inspectorId: uuid.inspector,
    qualityNcrId: uuid.ncr, supersedesWirId: uuid.supersedes, itpPointId: uuid.itp,
    inspectedAt: '2026-02-02T09:00:00.000Z', outcomeNote: 'Synthetic outcome note',
  });
  const html = wirDetailMarkup(row, context('viewer', {
    places: [{ id: uuid.place, name: 'Synthetic place', code: 'PL-01' }],
    assets: [{ id: uuid.asset, tag: 'TAG-01', name: 'Synthetic pump' }],
    documents: [{ id: 'doc-1', displayNumber: 'DOC-001',
      revisions: [{ id: uuid.revision, seq: 2, label: 'B' }] }],
    members: [{ user_id: uuid.requester, name: 'Synthetic Requester' },
      { user_id: uuid.inspector, name: 'Synthetic Inspector' }],
    ncrs: [{ id: uuid.ncr, displayNumber: 'NCR-0007', status: 'issued' }],
    wirs: [{ id: uuid.supersedes, displayNumber: 'WIR-0004' }],
    itpPoints: [{ id: uuid.itp, code: 'ITP-007', title: 'Synthetic linked point' }],
  }));
  assert.ok(html.includes('Synthetic place · PL-01'));
  assert.ok(html.includes('TAG-01 · Synthetic pump'));
  assert.ok(html.includes('DOC-001 · B'));
  assert.ok(html.includes('Synthetic Requester'));
  assert.ok(html.includes('Synthetic Inspector'));
  assert.ok(html.includes('NCR-0007'));
  assert.ok(html.includes('WIR-0004'));
  assert.ok(html.includes('ITP-007'));
  assert.doesNotMatch(html, /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
});

test('missing detail references show the neutral label in both languages', () => {
  const uuid = {
    place: '11111111-1111-4111-8111-111111111111',
    asset: '22222222-2222-4222-8222-222222222222',
    revision: '33333333-3333-4333-8333-333333333333',
    requester: '44444444-4444-4444-8444-444444444444',
    inspector: '55555555-5555-4555-8555-555555555555',
    ncr: '66666666-6666-4666-8666-666666666666',
    supersedes: '77777777-7777-4777-8777-777777777777',
    itp: '88888888-8888-4888-8888-888888888888',
  };
  for (const language of ['it', 'en']) {
    const translate = key => messages[language][key] ?? key;
    const row = wir({
      status: 'failed', placeId: uuid.place, assetId: uuid.asset, documentRevisionId: uuid.revision,
      requestedById: uuid.requester, inspectorId: uuid.inspector,
      qualityNcrId: uuid.ncr, supersedesWirId: uuid.supersedes, itpPointId: uuid.itp,
      inspectedAt: '2026-02-02T09:00:00.000Z', outcomeNote: 'Synthetic outcome note',
    });
    const html = wirDetailMarkup(row, context('viewer', {
      t: translate, language, places: [], assets: [], documents: [], members: [], ncrs: [], wirs: [],
      itpPoints: [],
    }));
    const neutral = language === 'it' ? 'Non disponibile' : 'Not available';
    assert.equal(messages[language].coreUnknown, neutral);
    assert.ok(html.split(neutral).length - 1 >= 8, language);
    assert.doesNotMatch(html, /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
    const list = wirRow(row, { t: translate, language, role: 'viewer', places: [] });
    assert.ok(list.includes(neutral));
    assert.doesNotMatch(list, /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
  }
});

test('the detail falls back to the legacy code when no linked point exists', () => {
  const html = wirDetailMarkup(wir({ itpPointId: null, itpPointCode: 'ITP-LEGACY-04' }),
    context('viewer', { itpPoints: [] }));
  assert.ok(html.includes('ITP-LEGACY-04'));
});

test('the shell loads ITP points for the create select and detail and invalidates ITP after changes', () => {
  assert.match(appSource, /freshApi\.listQualityItpPoints\(selected, \{ limit: QUALITY_ITP_LIST_LIMIT \}\)/);
  assert.match(appSource, /const \[places, listedPoints, linkedPoint\] = await Promise\.all/);
  assert.match(appSource, /pointId \? freshApi\.getQualityItpPoint\(pointId\) : Promise\.resolve\(null\)/);
  assert.match(appSource, /itpPointId: String\(data\.itpPointId/);
  const showCreate = appSource.slice(appSource.indexOf('async function showWirCreate('),
    appSource.indexOf('async function openWirDetail('));
  assert.match(showCreate, /async function showWirCreate\(prefill = null\)/);
  assert.match(showCreate, /prefill: formPrefill/);
  const submit = appSource.slice(appSource.indexOf('async function submitWirForm('),
    appSource.indexOf('function auditEntityType()'));
  assert.match(submit, /invalidateItps\(selected\)/);
  assert.match(submit, /String\(form\.dataset\.itpPoint/);
  assert.match(submit, /await showItpDetail\(itpSource\)/);
  assert.doesNotMatch(submit, /itp-wir-new/);
});

test('the inspection selector never offers a cancelled NCR', () => {
  const html = wirDetailMarkup(wir({ status: 'requested' }), context('owner', {
    ncrs: [
      { id: 'ncr-1', displayNumber: 'NCR-0001', status: 'issued' },
      { id: 'ncr-2', displayNumber: 'NCR-0002', status: 'cancelled' },
    ],
  }));
  assert.match(html, /NCR-0001/);
  assert.doesNotMatch(html, /NCR-0002/);
});
