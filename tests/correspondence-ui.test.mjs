import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

import { messages } from '../app/i18n.mjs';
import { createApi, correspondenceFromApi, correspondencePayload } from '../app/api.mjs';
import { navHubs, visibleModules } from '../app/domain.mjs';
import {
  canAnswer, canCancel, canClose, canDeleteAttachment, canEdit, canSetItems, canTransmit, canWrite,
  channelKey, correspondenceCreateFormMarkup, correspondenceDetailMarkup, correspondenceListMarkup,
  correspondenceMessageKeys, correspondenceRow, directionKey, dueBadgeMarkup, dueFlagFor, eventKey,
  formatCorrespondenceDate, hasTransmission, kindLabelKey, normalizeCorrespondence, shortHash,
  statusKey,
} from '../app/correspondence-ui.mjs';
// A namespace import keeps this suite loadable on code that predates the
// helper, so the regression test fails on the assertion and not on the import.
import * as correspondenceUi from '../app/correspondence-ui.mjs';

const appSource = await readFile(new URL('../app/app.mjs', import.meta.url), 'utf8');

const t = key => messages.it[key] ?? key;
const esc = value => String(value ?? '').replace(/[&<>"']/g,
  character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);
const context = (role = 'owner', extra = {}) => ({ role, offline: false, t, esc, language: 'it', ...extra });

const correspondence = (extra = {}) => ({
  id: 'corr-1', siteId: 'site-1', kind: 'rfi', number: 'RFI-001', displayNumber: 'RFI-001',
  subject: 'Synthetic request', body: null, direction: 'outgoing', counterparty: 'Synthetic counterparty',
  status: 'open', responseRequired: true, dueDate: null, version: 1,
  createdAt: '2026-01-10T08:00:00.000Z', updatedAt: '2026-01-10T08:00:00.000Z',
  recipients: [], items: [], events: [{ id: 'ev-1', event: 'recorded', recordedAt: '2026-01-10T08:00:00.000Z', version: 1 }],
  snapshots: [], attachments: [], ...extra,
});

test('every correspondence i18n key exists in both languages and is not the same string', () => {
  assert.ok(correspondenceMessageKeys.length > 60);
  for (const key of correspondenceMessageKeys) {
    const italian = messages.it[key];
    const english = messages.en[key];
    assert.equal(typeof italian, 'string', `it: ${key}`);
    assert.equal(typeof english, 'string', `en: ${key}`);
    assert.ok(italian.trim().length > 0, `it empty: ${key}`);
    assert.ok(english.trim().length > 0, `en empty: ${key}`);
    assert.notEqual(italian, english, `untranslated: ${key}`);
  }
});

test('the ten server error codes are translated and wired in the app', () => {
  const codes = ['CORRESPONDENCE_CONFLICT', 'CORRESPONDENCE_LOCKED', 'CORRESPONDENCE_ALREADY_TRANSMITTED',
    'CORRESPONDENCE_INVALID_TRANSITION', 'CORRESPONDENCE_NOT_ANSWERABLE', 'CORRESPONDENCE_ITEMS_REQUIRED',
    'CORRESPONDENCE_RECIPIENT_REQUIRED', 'CORRESPONDENCE_REVISION_NOT_ISSUED', 'CORRESPONDENCE_NOT_TRANSMITTAL',
    'CORRESPONDENCE_NUMBER_EXISTS'];
  for (const code of codes) assert.match(appSource, new RegExp(code), code);
  for (const key of ['correspondenceErrorConflict', 'correspondenceErrorLocked', 'correspondenceErrorAlreadyTransmitted',
    'correspondenceErrorInvalidTransition', 'correspondenceErrorNotAnswerable', 'correspondenceErrorItemsRequired',
    'correspondenceErrorRecipientRequired', 'correspondenceErrorRevisionNotIssued',
    'correspondenceErrorNotTransmittal', 'correspondenceErrorNumberExists']) {
    assert.equal(typeof messages.it[key], 'string', key);
    assert.equal(typeof messages.en[key], 'string', key);
  }
});

test('kind, status, channel, direction and event labels cover every server value', () => {
  for (const [value, key] of [['rfi', 'correspondenceKindRfi'], ['instruction', 'correspondenceKindInstruction'],
    ['notice', 'correspondenceKindNotice'], ['letter', 'correspondenceKindLetter'],
    ['transmittal', 'correspondenceKindTransmittal'], ['unknown', 'correspondenceKindUnknown']]) {
    assert.equal(kindLabelKey(value), key, value);
  }
  for (const [value, key] of [['open', 'correspondenceStatusOpen'], ['answered', 'correspondenceStatusAnswered'],
    ['closed', 'correspondenceStatusClosed'], ['cancelled', 'correspondenceStatusCancelled'],
    ['unknown', 'correspondenceStatusUnknown']]) {
    assert.equal(statusKey(value), key, value);
  }
  for (const [value, key] of [['email', 'correspondenceChannelEmail'], ['pec', 'correspondenceChannelPec'],
    ['portal', 'correspondenceChannelPortal'], ['handover', 'correspondenceChannelHandover'],
    ['post', 'correspondenceChannelPost'], ['other', 'correspondenceChannelOther']]) {
    assert.equal(channelKey(value), key, value);
  }
  assert.equal(directionKey('outgoing'), 'correspondenceDirectionOutgoing');
  assert.equal(directionKey('incoming'), 'correspondenceDirectionIncoming');
  assert.equal(eventKey('transmitted'), 'correspondenceEventTransmitted');
  assert.equal(eventKey('recorded'), 'correspondenceEventRecorded');
});

test('due flags follow response_required and the open state, and produce textual badges', () => {
  const today = '2026-02-10';
  assert.deepEqual(dueFlagFor({ status: 'open', responseRequired: true, dueDate: '2026-02-09' }, today),
    { overdue: true, dueSoon: false });
  assert.deepEqual(dueFlagFor({ status: 'open', responseRequired: true, dueDate: '2026-02-15' }, today),
    { overdue: false, dueSoon: true });
  assert.deepEqual(dueFlagFor({ status: 'open', responseRequired: true, dueDate: '2026-03-30' }, today),
    { overdue: false, dueSoon: false });
  // Without an answer requirement, or once answered, the clock is not a flag.
  assert.deepEqual(dueFlagFor({ status: 'open', responseRequired: false, dueDate: '2026-02-09' }, today),
    { overdue: false, dueSoon: false });
  assert.deepEqual(dueFlagFor({ status: 'answered', responseRequired: true, dueDate: '2026-02-09' }, today),
    { overdue: false, dueSoon: false });
  const overdue = correspondence({ status: 'open', responseRequired: true, dueDate: '2026-02-09', overdue: true });
  const soon = correspondence({ status: 'open', responseRequired: true, dueDate: '2026-02-15', overdue: false, dueSoon: true });
  assert.match(dueBadgeMarkup(overdue, context()), /Scaduta/);
  assert.match(dueBadgeMarkup(soon, context()), /In scadenza/);
  assert.equal(dueBadgeMarkup(correspondence(), context()), '');
});

test('action rules: one transmission, no answer without response_required, no edit afterwards', () => {
  const open = correspondence();
  assert.equal(canTransmit(open), true);
  assert.equal(canAnswer(open), true);
  assert.equal(canEdit(open), true);
  assert.equal(canClose(open), true);
  assert.equal(canCancel(open), true);
  assert.equal(canDeleteAttachment(open), true);

  const noAnswer = correspondence({ responseRequired: false });
  assert.equal(canAnswer(noAnswer), false);
  assert.equal(canTransmit(noAnswer), true);

  const transmitted = correspondence({ events: [{ event: 'recorded' }, { event: 'transmitted' }] });
  assert.equal(hasTransmission(transmitted), true);
  assert.equal(canTransmit(transmitted), false);
  assert.equal(canEdit(transmitted), false);
  assert.equal(canSetItems(transmitted), false);
  // Transmission alone does not close the answer or the file lock.
  assert.equal(canAnswer(transmitted), true);
  assert.equal(canDeleteAttachment(transmitted), true);

  const answered = correspondence({ status: 'answered' });
  assert.equal(canAnswer(answered), false);
  assert.equal(canClose(answered), true);
  assert.equal(canCancel(answered), true);

  for (const status of ['closed', 'cancelled']) {
    const terminal = correspondence({ status });
    assert.equal(canTransmit(terminal), false, status);
    assert.equal(canEdit(terminal), false, status);
    assert.equal(canClose(terminal), false, status);
    assert.equal(canCancel(terminal), false, status);
    assert.equal(canDeleteAttachment(terminal), false, status);
  }
});

test('roles: only owner and editor write, and never offline', () => {
  for (const role of ['owner', 'editor']) {
    assert.equal(canWrite(role), true, role);
    assert.equal(canWrite(role, true), false, role);
  }
  for (const role of ['viewer', 'verifier', 'worker', 'demo_user', undefined, '']) {
    assert.equal(canWrite(role), false, String(role));
  }
  assert.equal(canSetItems(correspondence({ kind: 'transmittal' })), true);
  assert.equal(canSetItems(correspondence({ kind: 'rfi' })), false);
});

test('list rows show every value escaped, including hostile strings', () => {
  const row = correspondence({
    number: undefined, displayNumber: '<b>RFI-001</b>', subject: '<img src=x onerror=alert(1)>',
    counterparty: '<script>alert(1)</script>',
  });
  const html = correspondenceListMarkup([row], context('viewer'));
  assert.match(html, /&lt;b&gt;RFI-001&lt;\/b&gt;/);
  assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt;/);
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.doesNotMatch(html, /<img src=x/);
  assert.doesNotMatch(html, /<script>/);
  assert.match(html, /Richiesta di informazioni \(RFI\)/);
  assert.match(html, /Aperta/);
});

test('an empty register states the empty condition instead of an empty table', () => {
  const html = correspondenceListMarkup([], context('viewer'));
  assert.match(html, /Nessuna corrispondenza per questo cantiere/);
  assert.doesNotMatch(html, /<table/);
});

test('detail markup escapes every nested user value and shows timeline, snapshots and attachments', () => {
  const row = correspondence({
    subject: '<svg onload=alert(1)>', body: '<script>alert(1)</script>',
    recipients: [{ kind: 'to', name: '<img src=x>', email: 'a"b@example.invalid' }],
    items: [{ id: 'item-1', documentRevisionId: 'rev-1', documentNumber: '<b>D-1</b>', revisionLabel: 'A' }],
    events: [{ id: 'e1', event: 'recorded', recordedAt: '2026-01-10T08:00:00.000Z', note: '<i>note</i>' }],
    snapshots: [{ id: 's1', snapshotHash: 'abcdef0123456789', createdAt: '2026-01-11T09:00:00.000Z' }],
    attachments: [{ id: 'a1', filename: '<script>x</script>.pdf', size: 12 }],
  });
  const html = correspondenceDetailMarkup(row, context('viewer'));
  assert.doesNotMatch(html, /<svg onload/);
  assert.doesNotMatch(html, /<script>/);
  assert.match(html, /&lt;svg onload=alert\(1\)&gt;/);
  assert.match(html, /&lt;img src=x&gt;/);
  assert.match(html, /&lt;i&gt;note&lt;\/i&gt;/);
  assert.match(html, /abcdef012345/);
  assert.doesNotMatch(html, /abcdef0123456789/);
  assert.match(html, /Corrispondenza|Cronologia|Istantanee|Allegati/);
  // A viewer reads but never writes.
  assert.equal(html.includes('data-correspondence-form'), false);
  assert.match(html, /Sola lettura/);
});

test('the detail offers each action only while the state allows it', () => {
  const open = correspondenceDetailMarkup(correspondence(), context('owner'));
  assert.match(open, /data-correspondence-form="edit"/);
  assert.match(open, /data-correspondence-form="transmit"/);
  assert.match(open, /data-correspondence-form="answer"/);
  assert.match(open, /data-correspondence-form="close"/);
  assert.match(open, /data-correspondence-form="cancel"/);
  assert.match(open, /Registra trasmissione/);
  assert.doesNotMatch(open, /\binvia\b/i);

  const transmitted = correspondenceDetailMarkup(
    correspondence({ events: [{ event: 'recorded' }, { event: 'transmitted' }] }), context('owner'));
  assert.equal(transmitted.includes('data-correspondence-form="edit"'), false);
  assert.equal(transmitted.includes('data-correspondence-form="transmit"'), false);
  // An answer is still possible after a transmission.
  assert.match(transmitted, /data-correspondence-form="answer"/);

  const closed = correspondenceDetailMarkup(correspondence({ status: 'closed' }), context('owner'));
  assert.equal(closed.includes('data-correspondence-form="edit"'), false);
  assert.equal(closed.includes('data-correspondence-form="transmit"'), false);
  assert.equal(closed.includes('correspondence-attachment-delete'), false);
  assert.ok(closed.includes('correspondence-attachment-download') === false
    || !closed.includes('data-command="correspondence-attachment-delete"'));
});

test('the transmittal editor starts from the existing revision list, not a placeholder', () => {
  const html = correspondenceDetailMarkup(correspondence({
    kind: 'transmittal', status: 'open', version: 2,
    items: [
      { documentRevisionId: 'rev-1', documentNumber: 'DOC-1', revisionLabel: 'A' },
      { documentRevisionId: 'rev-2', documentNumber: 'DOC-2', revisionLabel: 'B' },
    ],
  }), context('owner'));
  const textarea = html.match(/<textarea name="documentRevisionIds"[^>]*>([\s\S]*?)<\/textarea>/)?.[1] ?? '';
  assert.equal(textarea.trim().split('\n').map(line => line.trim()).join(','), 'rev-1,rev-2');
  assert.equal(/placeholder=/.test(html.match(/<textarea name="documentRevisionIds"[^>]*>/)?.[0] ?? ''), false);
});

test('each inline form action maps to the server event name', () => {
  const open = correspondenceDetailMarkup(correspondence(), context('owner'));
  for (const action of ['answer', 'close', 'cancel']) {
    const form = new RegExp(`data-correspondence-form="${action}"`);
    assert.match(open, form, action);
  }
  // The old code sent the raw action and translated only "answer", so this
  // negative check is the regression guard: close and cancel reached the server
  // as unaccepted event names.
  assert.equal(appSource.includes("kind === 'answer' ? 'answered' : kind"), false);
  assert.equal(typeof correspondenceUi.correspondenceEventName, 'function',
    'correspondence-ui exports correspondenceEventName');
  assert.equal(correspondenceUi.correspondenceEventName('answer'), 'answered');
  assert.equal(correspondenceUi.correspondenceEventName('close'), 'closed');
  assert.equal(correspondenceUi.correspondenceEventName('cancel'), 'cancelled');
  // A raw form action is never a valid event name.
  assert.equal(correspondenceUi.correspondenceEventName('transmit'), null);
  assert.equal(correspondenceUi.correspondenceEventName('create'), null);
  // The app sends the mapped name.
  assert.match(appSource, /event: correspondenceEventName\(kind\)/);
});

test('the create form carries recipients, response flag, due date and optional references', () => {
  const html = correspondenceCreateFormMarkup(context('owner'));
  assert.match(html, /id="correspondence-create-form"/);
  assert.match(html, /data-correspondence-recipients/);
  assert.match(html, /data-recipient-kind/);
  assert.match(html, /name="responseRequired"/);
  assert.match(html, /data-date-input/);
  assert.match(html, /name="documentRevisionId"/);
  assert.match(html, /name="documentRevisionIds"/);
  assert.match(html, /Aggiungi destinatario/);
});

test('api client sends the documented paths, methods and snake_case bodies', async () => {
  const calls = [];
  const reply = value => ({ status: 200, ok: true, headers: { get: () => null }, json: async () => value });
  const api = createApi({
    baseUrl: 'https://api.example.invalid',
    fetchImpl: async (url, options) => {
      calls.push({ url, options });
      if (options?.binary) return reply({});
      return reply([{
        id: 'corr-1', site_id: 'site-1', response_required: true, version: 1,
      }]);
    },
  });
  const list = await api.listCorrespondence('site-1', { kind: 'rfi', status: 'open' });
  assert.equal(calls.at(-1).url,
    'https://api.example.invalid/api/correspondence?site_id=site-1&kind=rfi&status=open&limit=500');
  assert.equal(calls.at(-1).options.method, undefined);
  assert.equal(list[0].siteId, 'site-1');
  assert.equal(list[0].responseRequired, true);

  await api.createCorrespondence({
    siteId: 'site-1', kind: 'rfi', number: 'RFI-1', subject: 'Subject', direction: 'outgoing',
    counterparty: 'Counterparty', responseRequired: true, dueDate: '2026-02-01',
    documentRevisionId: 'rev-1', recipients: [{ kind: 'to', name: 'Name', email: 'a@example.invalid' }],
    items: [{ documentRevisionId: 'rev-2' }],
  });
  assert.equal(calls.at(-1).url, 'https://api.example.invalid/api/correspondence');
  assert.equal(calls.at(-1).options.method, 'POST');
  const created = JSON.parse(calls.at(-1).options.body);
  assert.equal(created.site_id, 'site-1');
  assert.equal(created.response_required, true);
  assert.equal(created.due_date, '2026-02-01');
  assert.equal(created.document_revision_id, 'rev-1');
  assert.deepEqual(created.recipients, [{ kind: 'to', name: 'Name', email: 'a@example.invalid' }]);
  assert.deepEqual(created.items, [{ document_revision_id: 'rev-2' }]);

  await api.getCorrespondence('corr-1');
  assert.equal(calls.at(-1).url, 'https://api.example.invalid/api/correspondence/corr-1');

  await api.updateCorrespondence('corr-1', { subject: 'New', version: 2 });
  assert.equal(calls.at(-1).options.method, 'PATCH');
  assert.deepEqual(JSON.parse(calls.at(-1).options.body), { subject: 'New', version: 2 });

  await api.recordCorrespondenceEvent('corr-1', {
    event: 'transmitted', version: 2, channel: 'email', effectiveAt: '2026-01-31T09:30+01:00', note: 'Note',
  });
  assert.equal(calls.at(-1).url, 'https://api.example.invalid/api/correspondence/corr-1/events');
  assert.deepEqual(JSON.parse(calls.at(-1).options.body), {
    event: 'transmitted', channel: 'email', effective_at: '2026-01-31T09:30+01:00', note: 'Note', version: 2,
  });

  await api.setCorrespondenceItems('corr-1', { version: 3, documentRevisionIds: ['rev-1', 'rev-2'] });
  assert.equal(calls.at(-1).url, 'https://api.example.invalid/api/correspondence/corr-1/transmittal-items');
  assert.deepEqual(JSON.parse(calls.at(-1).options.body), { version: 3, document_revision_ids: ['rev-1', 'rev-2'] });

  await api.uploadCorrespondenceAttachment('corr-1', {
    filename: 'synthetic.pdf', content_type: 'application/pdf', data_base64: 'AA==',
  });
  assert.equal(calls.at(-1).url, 'https://api.example.invalid/api/correspondence/corr-1/attachment');
  assert.deepEqual(JSON.parse(calls.at(-1).options.body),
    { filename: 'synthetic.pdf', content_type: 'application/pdf', data_base64: 'AA==' });

  assert.equal(api.correspondenceAttachmentUrl('corr-1', 'att-1'),
    'https://api.example.invalid/api/correspondence/corr-1/attachments/att-1');
  await api.deleteCorrespondenceAttachment('corr-1', 'att-1');
  assert.equal(calls.at(-1).url, 'https://api.example.invalid/api/correspondence/corr-1/attachments/att-1');
  assert.equal(calls.at(-1).options.method, 'DELETE');
});

test('the api mapper rebuilds nested arrays as camelCase', () => {
  const mapped = correspondenceFromApi({
    id: 'corr-1', site_id: 'site-1', display_number: 'RFI-1', response_required: true,
    due_date: '2026-02-01', document_revision_id: 'rev-1',
    recipients: [{ kind: 'to', name: 'Name', ordinal: 1 }],
    items: [{ document_revision_id: 'rev-1', document_number: 'D-1', revision_label: 'A' }],
    events: [{ id: 'e1', event: 'recorded', recorded_at: '2026-01-10T08:00:00.000Z', effective_at: null }],
    snapshots: [{ id: 's1', snapshot_hash: 'abc', content: { response_required: true }, recipients: [], attachments: [] }],
    attachments: [{ id: 'a1', created_at: '2026-01-10T08:00:00.000Z', content_sha256: 'deadbeef' }],
  });
  assert.equal(mapped.siteId, 'site-1');
  assert.equal(mapped.displayNumber, 'RFI-1');
  assert.equal(mapped.responseRequired, true);
  assert.equal(mapped.dueDate, '2026-02-01');
  assert.equal(mapped.documentRevisionId, 'rev-1');
  assert.equal(mapped.recipients[0].name, 'Name');
  assert.equal(mapped.items[0].documentNumber, 'D-1');
  assert.equal(mapped.items[0].revisionLabel, 'A');
  assert.equal(mapped.events[0].recordedAt, '2026-01-10T08:00:00.000Z');
  assert.equal(mapped.snapshots[0].snapshotHash, 'abc');
  assert.equal(mapped.snapshots[0].content.responseRequired, true);
  assert.equal(mapped.attachments[0].createdAt, '2026-01-10T08:00:00.000Z');
  assert.equal(mapped.attachments[0].contentSha256, 'deadbeef');
});

test('the payload keeps omitted fields out and maps the single revision separately', () => {
  assert.deepEqual(correspondencePayload({ version: 2 }), { version: 2 });
  assert.deepEqual(correspondencePayload({ due_date: '2026-02-01', response_required: false }),
    { due_date: '2026-02-01', response_required: false });
  assert.deepEqual(correspondencePayload({ items: ['rev-1'] }), { items: [{ document_revision_id: 'rev-1' }] });
});

test('the correspondence entry is gated by the strict documents module', () => {
  const withDocuments = navHubs({ documents: true }).flatMap(hub => hub.items);
  assert.ok(withDocuments.includes('correspondence'));
  assert.ok(withDocuments.includes('documents'));
  const without = navHubs({}).flatMap(hub => hub.items);
  // S4-I2: correspondence stays gated on the strict grant, but the documents
  // view itself is Core consultation and stays navigable without it.
  assert.equal(without.includes('correspondence'), false);
  assert.equal(without.includes('documents'), true);
  assert.deepEqual(visibleModules(['correspondence'], { documents: 1 }), ['correspondence']);
  assert.deepEqual(visibleModules(['correspondence'], { documents: false }), []);
  assert.deepEqual(visibleModules(['documents'], {}), ['documents']);
});

test('the view fetches nothing when the documents module is off', () => {
  assert.match(appSource, /if \(!moduleVisible\(view\)\)/);
  assert.match(appSource, /correspondence: renderCorrespondence/);
  const start = appSource.indexOf('function renderCorrespondence()');
  const end = appSource.indexOf('function showCorrespondenceCreate()', start);
  const renderer = appSource.slice(start, end);
  assert.ok(start >= 0 && end > start);
  assert.match(renderer, /if \(view !== 'correspondence' \|\| !documentsControl\(\)\) return;/);
  assert.ok(renderer.indexOf('documentsControl') < renderer.indexOf('loadCorrespondence'));
  // The list is online only and never queues a write.
  assert.match(renderer, /offline \|\| !navigator\.onLine/);
});

test('formatting helpers do not invent a date and shorten only the snapshot hash', () => {
  assert.equal(formatCorrespondenceDate(null), '—');
  assert.equal(formatCorrespondenceDate('not-a-date'), '—');
  assert.match(formatCorrespondenceDate('2026-02-01'), /2026/);
  assert.equal(shortHash('abcdef0123456789'), 'abcdef012345');
  assert.equal(normalizeCorrespondence({ response_required: 1 }).responseRequired, true);
  assert.equal(normalizeCorrespondence({ response_required: 0 }).responseRequired, false);
});
