import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

import { messages } from '../app/i18n.mjs';
import { createApi, qualityNcrFromApi, qualityNcrPayload } from '../app/api.mjs';
import { initialView, navGroups, visibleModules } from '../app/domain.mjs';
import {
  canAcceptResponse, canCancelNcr, canCloseNcr, canDeleteNcrAttachment, canEditDraftNcr, canIssueNcr,
  canRecordResponse, canRejectResponse, canUploadNcrAttachment, canVerifyResolution, currentQualityResponse,
  formatQualityInstant, isQualityTerminal, needsResolutionEvidence, normalizeQualityNcr,
  qualityCanVerify, qualityCanWrite, qualityDispositionKey, qualityEventKey, qualityMessageKeys,
  qualityNcrCreateFormMarkup, qualityNcrDetailMarkup, qualityNcrEditFormMarkup, qualityNcrFiltersMarkup, qualityNcrListMarkup,
  qualityNcrRow, qualitySeverityKey, qualitySourceKey, qualityStatusKey, QUALITY_NCR_LIST_LIMIT,
  severityBadgeMarkup,
} from '../app/quality-ui.mjs';

const appSource = await readFile(new URL('../app/app.mjs', import.meta.url), 'utf8');
const swSource = await readFile(new URL('../app/sw.js', import.meta.url), 'utf8');

const t = key => messages.it[key] ?? key;
const esc = value => String(value ?? '').replace(/[&<>"']/g,
  character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);
const context = (role = 'owner', extra = {}) =>
  ({ role, userId: 'user-owner', offline: false, t, esc, language: 'it', ...extra });

const response = (extra = {}) =>
  ({ id: 'resp-1', seq: 1, disposition: 'rework', note: 'Synthetic response',
    technicalAuthorizationRef: null, responseBy: 'user-editor', responseAt: '2026-02-02T09:00:00.000Z', ...extra });
const attachment = (extra = {}) =>
  ({ id: 'att-1', filename: 'synthetic.pdf', mime: 'application/pdf', size: 12,
    sha256: 'deadbeef', createdAt: '2026-02-02T09:00:00.000Z', ...extra });
const ncr = (extra = {}) => ({
  id: 'ncr-1', siteId: 'site-1', number: 1, displayNumber: 'NCR-0001', externalReference: null,
  title: 'Synthetic nonconformance', description: 'Synthetic description',
  severity: 'high', source: 'internal', status: 'draft',
  placeId: null, assetId: null, responsibleCompanyId: null,
  responsibleCompanyName: 'Synthetic company', documentRevisionId: null,
  currentResponseId: null, acceptedResponseId: null, acceptedAt: null,
  resolutionVerifiedById: null, resolutionVerifiedAt: null, resolutionEvidenceNote: null,
  closedAt: null, version: 1,
  createdAt: '2026-02-01T08:00:00.000Z', updatedAt: '2026-02-01T08:00:00.000Z',
  responses: [], events: [{ id: 'ev-0', event: 'issued', at: '2026-02-01T08:00:00.000Z', version: 1 }],
  attachments: [], ...extra,
});
const inReview = extra => ncr({
  status: 'response_recorded', currentResponseId: 'resp-1', responses: [response()], version: 3, ...extra,
});
const accepted = extra => ncr({
  status: 'response_accepted', currentResponseId: 'resp-1', acceptedResponseId: 'resp-1',
  responses: [response()], attachments: [attachment()], version: 4, ...extra,
});

test('every quality i18n key exists in both languages and is not the same string', () => {
  assert.ok(qualityMessageKeys.length > 90);
  for (const key of qualityMessageKeys) {
    const italian = messages.it[key];
    const english = messages.en[key];
    assert.equal(typeof italian, 'string', `it: ${key}`);
    assert.equal(typeof english, 'string', `en: ${key}`);
    assert.ok(italian.trim().length > 0, `it empty: ${key}`);
    assert.ok(english.trim().length > 0, `en empty: ${key}`);
    assert.notEqual(italian, english, `untranslated: ${key}`);
  }
});

test('the server error codes are translated and wired in the app', () => {
  const codes = {
    QUALITY_NCR_CONFLICT: 'qualityErrorConflict', QUALITY_NCR_TRANSITION: 'qualityErrorTransition',
    QUALITY_NCR_SELF_ACCEPT: 'qualityErrorSelfAccept', QUALITY_NCR_SELF_VERIFY: 'qualityErrorSelfVerify',
    QUALITY_NCR_EVIDENCE_REQUIRED: 'qualityErrorEvidenceRequired',
    QUALITY_NCR_EVIDENCE_FROZEN: 'qualityErrorEvidenceFrozen', QUALITY_NCR_NOT_FOUND: 'qualityErrorNotFound',
    QUALITY_NCR_LOCKED: 'qualityErrorLocked', QUALITY_NCR_INCOMPLETE: 'qualityErrorIncomplete',
    QUALITY_NCR_REVISION_NOT_ISSUED: 'qualityErrorRevisionNotIssued',
    QUALITY_NCR_NUMBER_EXISTS: 'qualityErrorNumberExists', QUALITY_NCR_FORBIDDEN: 'qualityErrorForbidden',
  };
  for (const [code, key] of Object.entries(codes)) {
    assert.match(appSource, new RegExp(`${code}: '${key}'`), code);
    assert.equal(typeof messages.it[key], 'string', `it: ${key}`);
    assert.equal(typeof messages.en[key], 'string', `en: ${key}`);
    assert.notEqual(messages.it[key], messages.en[key], `untranslated: ${key}`);
  }
  // The capability denial the server actually raises is translated too, and the
  // shared validation error keeps its existing message.
  assert.match(appSource, /FORBIDDEN: 'forbidden'/);
  assert.match(appSource, /VALIDATION_ERROR: 'invalidData'/);
});

test('severity, status, source, disposition and event labels cover every server value', () => {
  for (const [value, key] of [['low', 'qualitySeverityLow'], ['medium', 'qualitySeverityMedium'],
    ['high', 'qualitySeverityHigh'], ['critical', 'qualitySeverityCritical'],
    ['unknown', 'qualitySeverityUnknown']]) {
    assert.equal(qualitySeverityKey(value), key, value);
  }
  for (const [value, key] of [['draft', 'qualityStatusDraft'], ['issued', 'qualityStatusIssued'],
    ['response_recorded', 'qualityStatusResponseRecorded'], ['response_accepted', 'qualityStatusResponseAccepted'],
    ['resolution_verified', 'qualityStatusResolutionVerified'], ['closed', 'qualityStatusClosed'],
    ['cancelled', 'qualityStatusCancelled'], ['unknown', 'qualityStatusUnknown']]) {
    assert.equal(qualityStatusKey(value), key, value);
  }
  for (const [value, key] of [['internal', 'qualitySourceInternal'], ['external', 'qualitySourceExternal'],
    ['client', 'qualitySourceClient'], ['audit', 'qualitySourceAudit'], ['unknown', 'qualitySourceUnknown']]) {
    assert.equal(qualitySourceKey(value), key, value);
  }
  for (const [value, key] of [['rework', 'qualityDispositionRework'], ['repair', 'qualityDispositionRepair'],
    ['replace', 'qualityDispositionReplace'], ['reject', 'qualityDispositionReject'],
    ['use_as_is', 'qualityDispositionUseAsIs'], ['other', 'qualityDispositionOther'],
    ['unknown', 'qualityDispositionUnknown']]) {
    assert.equal(qualityDispositionKey(value), key, value);
  }
  for (const value of ['issued', 'response_recorded', 'response_accepted', 'response_rejected',
    'resolution_verified', 'closed', 'cancelled']) {
    assert.equal(qualityEventKey(value), `qualityEvent${value.split('_').map(part =>
      part.charAt(0).toUpperCase() + part.slice(1)).join('')}`, value);
  }
  assert.equal(qualityEventKey('unheard_of'), 'qualityEventUnknown');
});

test('severity and status render as textual badges for every value', () => {
  for (const [severity, label] of [['low', 'Bassa'], ['medium', 'Media'], ['high', 'Alta'], ['critical', 'Critica']]) {
    const html = severityBadgeMarkup(ncr({ severity }), context('viewer'));
    assert.match(html, new RegExp(`quality-severity-${severity}`), severity);
    assert.ok(html.includes(label), `${severity}: ${label}`);
  }
  for (const [status, label] of [['draft', 'Bozza'], ['issued', 'Emesso'],
    ['response_recorded', 'Risposta registrata'], ['response_accepted', 'Risposta accettata'],
    ['resolution_verified', 'Risoluzione verificata'], ['closed', 'Chiuso'], ['cancelled', 'Annullato']]) {
    const html = qualityNcrRow(ncr({ status }), context('viewer'));
    assert.match(html, new RegExp(`quality-status-${status}`), status);
    assert.ok(html.includes(label), `${status}: ${label}`);
  }
  // An unknown value still reads as a badge instead of becoming a key.
  assert.ok(severityBadgeMarkup(ncr({ severity: 'unheard_of' }), context()).includes('Non riconosciuta'));
  assert.ok(qualityNcrRow(ncr({ status: 'unheard_of' }), context()).includes('Non riconosciuto'));
});

test('action rules follow the state machine, including self-accept and evidence', () => {
  const draft = ncr();
  assert.equal(canEditDraftNcr(draft), true);
  assert.equal(canIssueNcr(draft), true);
  assert.equal(canRecordResponse(draft), false);
  assert.equal(canAcceptResponse(draft, { userId: 'user-manager' }), false);
  assert.equal(canVerifyResolution(draft), false);
  assert.equal(canCloseNcr(draft), false);
  assert.equal(canCancelNcr(draft), true);
  // Issue needs the fields the server checks again inside the transaction.
  for (const missing of ['title', 'description', 'severity', 'responsibleCompanyName']) {
    assert.equal(canIssueNcr(ncr({ [missing]: null })), false, missing);
  }

  const issued = ncr({ status: 'issued', version: 2 });
  assert.equal(canEditDraftNcr(issued), false);
  assert.equal(canIssueNcr(issued), false);
  assert.equal(canRecordResponse(issued), true);
  assert.equal(canCloseNcr(issued), false);
  assert.equal(canCancelNcr(issued), true);

  const review = inReview();
  assert.equal(canRecordResponse(review), false);
  assert.equal(canRejectResponse(review), true);
  assert.equal(canVerifyResolution(review), false);
  assert.equal(canCloseNcr(review), false);
  // The author of the response never accepts it; another verifier does.
  assert.equal(canAcceptResponse(review, { userId: 'user-editor' }), false);
  assert.equal(canAcceptResponse(review, { userId: 'user-manager' }), true);
  assert.equal(currentQualityResponse(review)?.id, 'resp-1');

  const withoutEvidence = ncr({
    status: 'response_accepted', responses: [response()], acceptedResponseId: 'resp-1', attachments: [],
  });
  assert.equal(canVerifyResolution(withoutEvidence), false);
  assert.equal(needsResolutionEvidence(withoutEvidence), true);
  assert.equal(canVerifyResolution(accepted()), true);
  assert.equal(needsResolutionEvidence(accepted()), false);
  assert.equal(canCloseNcr(accepted()), false);

  const verified = ncr({ status: 'resolution_verified', attachments: [attachment()],
    resolutionEvidenceNote: 'Synthetic evidence', resolutionVerifiedAt: '2026-02-03T09:00:00.000Z' });
  assert.equal(canCloseNcr(verified), true);
  assert.equal(canVerifyResolution(verified), false);
  assert.equal(canCancelNcr(verified), true);
  // The server refuses an attachment change only from closed and cancelled, so
  // the interface keeps offering it while the record is still open.
  assert.equal(canUploadNcrAttachment(verified), true);

  for (const status of ['closed', 'cancelled']) {
    const terminal = ncr({ status });
    assert.equal(isQualityTerminal(terminal), true, status);
    assert.equal(canIssueNcr(terminal), false, status);
    assert.equal(canEditDraftNcr(terminal), false, status);
    assert.equal(canRecordResponse(terminal), false, status);
    assert.equal(canAcceptResponse(terminal, { userId: 'user-manager' }), false, status);
    assert.equal(canRejectResponse(terminal), false, status);
    assert.equal(canVerifyResolution(terminal), false, status);
    assert.equal(canCloseNcr(terminal), false, status);
    assert.equal(canCancelNcr(terminal), false, status);
    assert.equal(canUploadNcrAttachment(terminal), false, status);
    assert.equal(canDeleteNcrAttachment(terminal), false, status);
  }
});

test('roles: owner and editor write, a site manager may verify, nothing writes offline', () => {
  for (const role of ['owner', 'editor']) {
    assert.equal(qualityCanWrite(role), true, role);
    assert.equal(qualityCanWrite(role, true), false, role);
    assert.equal(qualityCanVerify(role), true, role);
    assert.equal(qualityCanVerify(role, true), false, role);
  }
  for (const role of ['worker', 'demo_user', 'quality', undefined, '']) {
    assert.equal(qualityCanWrite(role), false, String(role));
    assert.equal(qualityCanVerify(role), false, String(role));
  }
  assert.equal(qualityCanVerify('site_manager'), true);
  assert.equal(qualityCanWrite('site_manager'), false);
});

test('the detail offers each action only while the state allows it and sends the version read', () => {
  const draft = qualityNcrDetailMarkup(ncr({ version: 7 }), context('owner'));
  assert.match(draft, /data-quality-form="edit"/);
  assert.match(draft, /data-quality-form="issue"/);
  assert.match(draft, /data-quality-form="cancel"/);
  assert.match(draft, /data-quality-form="attachment"/);
  assert.equal(draft.includes('data-quality-form="respond"'), false);
  assert.match(draft, /data-version="7"/);
  // Every *versioned* form carries the version that was read: the attachment
  // route is not versioned by the server, so it carries no version at all.
  for (const tag of draft.match(/<form[^>]*>/g) ?? []) {
    if (!tag.includes('data-quality-form=') || tag.includes('data-quality-form="attachment"')) continue;
    assert.match(tag, /data-version="7"/, tag);
  }
  assert.equal(/data-quality-form="attachment"[^>]*data-version/.test(draft), false);

  const issued = qualityNcrDetailMarkup(ncr({ status: 'issued' }), context('owner'));
  assert.equal(issued.includes('data-quality-form="edit"'), false);
  assert.match(issued, /data-quality-form="respond"/);
  assert.match(issued, /Registra risposta/);

  const review = qualityNcrDetailMarkup(inReview(), context('owner', { userId: 'user-manager' }));
  assert.match(review, /data-quality-form="accept"/);
  assert.match(review, /data-quality-form="reject"/);
  assert.equal(review.includes('data-quality-form="verify"'), false);

  const verified = qualityNcrDetailMarkup(ncr({
    status: 'resolution_verified', attachments: [attachment()], resolutionEvidenceNote: 'Synthetic evidence',
  }), context('owner'));
  assert.match(verified, /data-quality-form="close"/);
  assert.equal(verified.includes('data-quality-form="verify"'), false);
  assert.match(verified, /Synthetic evidence/);
});

test('the acceptance control is not offered to the response author', () => {
  const review = inReview();
  const author = qualityNcrDetailMarkup(review, context('editor', { userId: 'user-editor' }));
  assert.equal(author.includes('data-quality-form="accept"'), false);
  assert.match(author, /l’autore di questa risposta/i);
  // The same record, read by another verifier, does offer the acceptance.
  const other = qualityNcrDetailMarkup(review, context('site_manager', { userId: 'user-manager' }));
  assert.match(other, /data-quality-form="accept"/);
  assert.equal(other.includes('l’autore di questa risposta'), false);
  // A viewer has no authoring control. A verification control may appear because
  // the S1 verify capability can be assigned to a viewer membership; the server
  // decides and a denial is translated.
  const viewer = qualityNcrDetailMarkup(review, context('viewer', { userId: 'user-viewer' }));
  assert.equal(viewer.includes('data-quality-form="response"'), false);
  assert.match(viewer, /data-quality-form="accept"/);
});

test('verification requires evidence: the form appears only with an attachment', () => {
  const withoutEvidence = qualityNcrDetailMarkup(ncr({
    status: 'response_accepted', responses: [response()], acceptedResponseId: 'resp-1', attachments: [],
  }), context('owner'));
  assert.equal(withoutEvidence.includes('data-quality-form="verify"'), false);
  assert.match(withoutEvidence, /almeno un allegato di evidenza/);
  const withEvidence = qualityNcrDetailMarkup(accepted(), context('owner'));
  assert.match(withEvidence, /data-quality-form="verify"/);
  assert.match(withEvidence, /name="resolutionEvidenceNote"/);
});

test('list rows escape every user value, including hostile strings', () => {
  const row = ncr({
    displayNumber: '<b>NCR-0001</b>', title: '<img src=x onerror=alert(1)>',
    responsibleCompanyName: '<script>alert(1)</script>', severity: 'low', status: 'issued',
  });
  const html = qualityNcrListMarkup([row], context('viewer'));
  assert.match(html, /&lt;b&gt;NCR-0001&lt;\/b&gt;/);
  assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt;/);
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.doesNotMatch(html, /<img src=x/);
  assert.doesNotMatch(html, /<script>/);
  assert.match(html, /Bassa/);
  assert.match(html, /Emesso/);
});

test('an empty register states the empty condition instead of an empty table', () => {
  const html = qualityNcrListMarkup([], context('viewer'));
  assert.match(html, /Nessun NCR per questo cantiere/);
  assert.doesNotMatch(html, /<table/);
  assert.equal(QUALITY_NCR_LIST_LIMIT, 500);
  // A full page says it is bounded instead of passing itself off as complete.
  const page = Array.from({ length: QUALITY_NCR_LIST_LIMIT }, (_, index) =>
    ncr({ id: `ncr-${index}`, title: `Synthetic ${index}` }));
  assert.match(qualityNcrListMarkup(page, context('viewer')),
    new RegExp(`al massimo ${QUALITY_NCR_LIST_LIMIT} NCR`));
});

test('detail markup escapes every nested user value and shows responses, timeline and evidence', () => {
  const row = ncr({
    status: 'resolution_verified', title: '<svg onload=alert(1)>', description: '<script>alert(1)</script>',
    responsibleCompanyName: '<img src=x>', externalReference: '"><b>x</b>',
    responses: [response({ note: '<i>note</i>', technicalAuthorizationRef: '<em>auth</em>' })],
    events: [{ id: 'ev-1', event: 'issued', at: '2026-02-01T08:00:00.000Z', note: '<u>event</u>' }],
    attachments: [attachment({ filename: '<script>x</script>.pdf' })],
    resolutionEvidenceNote: '<b>evidence</b>',
  });
  const html = qualityNcrDetailMarkup(row, context('viewer'));
  for (const fragment of ['<svg onload', '<script>', '<img src=x>', '<i>', '<em>', '<u>', '<b>evidence']) {
    assert.equal(html.includes(fragment), false, fragment);
  }
  assert.match(html, /&lt;svg onload=alert\(1\)&gt;/);
  assert.match(html, /&lt;i&gt;note&lt;\/i&gt;/);
  assert.match(html, /&lt;em&gt;auth&lt;\/em&gt;/);
  assert.match(html, /&lt;u&gt;event&lt;\/u&gt;/);
  assert.match(html, /&lt;b&gt;evidence&lt;\/b&gt;/);
  assert.match(html, /Risposta 1/);
  assert.match(html, /Cronologia/);
  assert.match(html, /Verifica della risoluzione/);
  assert.match(html, /Allegati/);
});

test('the edit form preserves the registry company until the name is replaced', () => {
  const row = ncr({ status: 'draft', responsibleCompanyId: 'company-1', responsibleCompanyName: 'Synthetic company' });
  const html = qualityNcrEditFormMarkup(row, context('owner'));
  assert.match(html, /<input type="hidden" name="responsibleCompanyId" value="company-1">/);
  assert.match(html, /data-company-name="Synthetic company"/);
  // The submit path keeps the id only while the typed name is unchanged.
  assert.match(appSource, /unchangedCompany \? \{\} : \{/);
  assert.match(appSource, /form\.dataset\.companyName/);
  assert.match(appSource, /responsibleCompanyId: null, responsibleCompanyName/);
});

test('a recorded response is never editable from the interface', () => {
  for (const status of ['response_recorded', 'response_accepted', 'resolution_verified', 'closed']) {
    const html = qualityNcrDetailMarkup(ncr({ status, responses: [response()], attachments: [attachment()] }),
      context('owner'));
    assert.equal(/data-quality-form="edit"/.test(html), false, status);
    assert.equal(/data-command="quality-response-(edit|delete)"/.test(html), false, status);
    assert.match(html, /immutabile/, status);
  }
});

test('filters offer every status and severity plus an all-values option', () => {
  const html = qualityNcrFiltersMarkup({ status: 'issued', severity: 'high' }, context());
  assert.match(html, /data-quality-filter="status"/);
  assert.match(html, /data-quality-filter="severity"/);
  assert.match(html, /value="issued" selected/);
  assert.match(html, /value="high" selected/);
  assert.match(html, /Tutti gli stati/);
  assert.match(html, /Tutte le gravità/);
  for (const status of ['draft', 'response_recorded', 'response_accepted', 'resolution_verified', 'cancelled']) {
    assert.match(html, new RegExp(`value="${status}"`), status);
  }
  for (const severity of ['low', 'medium', 'high', 'critical']) {
    assert.match(html, new RegExp(`value="${severity}"`), severity);
  }
});

test('the create form uses registry companies when available and free text otherwise', () => {
  const free = qualityNcrCreateFormMarkup(context('owner'));
  assert.match(free, /id="quality-create-form"/);
  assert.match(free, /name="responsibleCompanyName"[^>]*required/);
  assert.equal(free.includes('name="responsibleCompanyId"'), false);
  assert.match(free, /name="placeId"/);
  assert.match(free, /name="assetId"/);
  assert.match(free, /name="documentRevisionId"/);
  assert.match(free, /name="externalReference"/);

  const withRegistry = qualityNcrCreateFormMarkup(context('owner', {
    companies: [{ id: 'company-1', name: 'Synthetic company' }],
  }));
  assert.match(withRegistry, /name="responsibleCompanyId"/);
  assert.match(withRegistry, /<option value="company-1">Synthetic company<\/option>/);
  assert.match(withRegistry, /name="responsibleCompanyName"/);
});

test('api client sends the documented paths, methods and snake_case bodies', async () => {
  const calls = [];
  const reply = value => ({ status: 200, ok: true, headers: { get: () => null }, json: async () => value });
  const api = createApi({
    baseUrl: 'https://api.example.invalid',
    fetchImpl: async (url, options) => {
      calls.push({ url, options });
      if (options?.method === 'POST' || options?.method === 'PATCH') {
        return reply({ id: 'ncr-1', site_id: 'site-1', version: 2 });
      }
      if (options?.method === 'DELETE') return reply({});
      return reply([{ id: 'ncr-1', site_id: 'site-1', display_number: 'NCR-0001', version: 1 }]);
    },
  });
  const list = await api.listQualityNcrs('site-1', { status: 'issued', severity: 'high' });
  assert.equal(calls.at(-1).url,
    'https://api.example.invalid/api/quality/ncrs?site_id=site-1&status=issued&severity=high&limit=500');
  assert.equal(calls.at(-1).options.method, undefined);
  assert.equal(list[0].siteId, 'site-1');
  assert.equal(list[0].displayNumber, 'NCR-0001');

  await api.createQualityNcr({
    siteId: 'site-1', title: 'Title', description: 'Description', severity: 'high', source: 'internal',
    placeId: null, assetId: null, responsibleCompanyId: 'company-1',
    responsibleCompanyName: 'Synthetic company', documentRevisionId: null, externalReference: null,
  });
  assert.equal(calls.at(-1).url, 'https://api.example.invalid/api/quality/ncrs');
  assert.equal(calls.at(-1).options.method, 'POST');
  assert.deepEqual(JSON.parse(calls.at(-1).options.body), {
    site_id: 'site-1', title: 'Title', description: 'Description', severity: 'high', source: 'internal',
    place_id: null, asset_id: null, responsible_company_id: 'company-1',
    responsible_company_name: 'Synthetic company', document_revision_id: null, external_reference: null,
  });

  await api.getQualityNcr('ncr-1');
  assert.equal(calls.at(-1).url, 'https://api.example.invalid/api/quality/ncrs/ncr-1');

  await api.updateQualityNcr('ncr-1', { title: 'New', version: 2 });
  assert.equal(calls.at(-1).url, 'https://api.example.invalid/api/quality/ncrs/ncr-1');
  assert.equal(calls.at(-1).options.method, 'PATCH');
  assert.deepEqual(JSON.parse(calls.at(-1).options.body), { title: 'New', version: 2 });

  await api.recordQualityNcrEvent('ncr-1', {
    event: 'response_recorded', version: 2, disposition: 'rework', note: 'Note', technicalAuthorizationRef: 'A-1',
  });
  assert.equal(calls.at(-1).url, 'https://api.example.invalid/api/quality/ncrs/ncr-1/events');
  assert.deepEqual(JSON.parse(calls.at(-1).options.body), {
    event: 'response_recorded', disposition: 'rework', note: 'Note', technical_authorization_ref: 'A-1', version: 2,
  });

  await api.uploadQualityNcrAttachment('ncr-1', {
    filename: 'synthetic.pdf', content_type: 'application/pdf', data_base64: 'AA==',
  });
  assert.equal(calls.at(-1).url, 'https://api.example.invalid/api/quality/ncrs/ncr-1/attachment');
  assert.deepEqual(JSON.parse(calls.at(-1).options.body),
    { filename: 'synthetic.pdf', content_type: 'application/pdf', data_base64: 'AA==' });

  assert.equal(api.qualityNcrAttachmentUrl('ncr-1', 'att-1'),
    'https://api.example.invalid/api/quality/ncrs/ncr-1/attachments/att-1');
  await api.deleteQualityNcrAttachment('ncr-1', 'att-1');
  assert.equal(calls.at(-1).url, 'https://api.example.invalid/api/quality/ncrs/ncr-1/attachments/att-1');
  assert.equal(calls.at(-1).options.method, 'DELETE');
});

test('the api mapper rebuilds the nested responses, events and attachments', () => {
  const mapped = qualityNcrFromApi({
    id: 'ncr-1', site_id: 'site-1', display_number: 'NCR-0001', external_reference: 'EXT-1',
    responsible_company_id: 'company-1', responsible_company_name: 'Synthetic company',
    document_revision_id: 'rev-1', current_response_id: 'resp-1', resolution_evidence_note: null,
    responses: [{ id: 'resp-1', ncr_id: 'ncr-1', seq: 1, technical_authorization_ref: 'A-1',
      response_by_id: 'user-editor', response_at: '2026-02-02T09:00:00.000Z' }],
    events: [{ id: 'ev-1', event: 'response_recorded', actor_id: 'user-editor',
      at: '2026-02-02T09:00:00.000Z', response_id: 'resp-1' }],
    attachments: [{ id: 'att-1', created_at: '2026-02-02T09:00:00.000Z', content_sha256: 'deadbeef' }],
  });
  assert.equal(mapped.siteId, 'site-1');
  assert.equal(mapped.displayNumber, 'NCR-0001');
  assert.equal(mapped.externalReference, 'EXT-1');
  assert.equal(mapped.responsibleCompanyId, 'company-1');
  assert.equal(mapped.documentRevisionId, 'rev-1');
  assert.equal(mapped.responses[0].technicalAuthorizationRef, 'A-1');
  assert.equal(mapped.responses[0].responseById, 'user-editor');
  assert.equal(mapped.events[0].actorId, 'user-editor');
  assert.equal(mapped.events[0].responseId, 'resp-1');
  assert.equal(mapped.attachments[0].contentSha256, 'deadbeef');
  // The module reads the author of a response from either spelling.
  assert.equal(normalizeQualityNcr(mapped).responses[0].responseBy, 'user-editor');
});

test('the payload keeps omitted fields out and never invents a version', () => {
  assert.deepEqual(qualityNcrPayload({ version: 2 }), { version: 2 });
  assert.deepEqual(qualityNcrPayload({ event: 'issued', version: 3 }), { event: 'issued', version: 3 });
  assert.deepEqual(qualityNcrPayload({ place_id: null }), { place_id: null });
  assert.deepEqual(qualityNcrPayload({ note: 'x' }), { note: 'x' });
});

test('the quality entry is gated by the strict quality module', () => {
  assert.equal(initialView({ width: 1440, hash: '#quality' }), 'quality');
  const withQuality = navGroups({ quality: true }).flatMap(group => group.items);
  assert.ok(withQuality.includes('quality'));
  const without = navGroups({}).flatMap(group => group.items);
  assert.equal(without.includes('quality'), false);
  assert.deepEqual(visibleModules(['quality'], { quality: 1 }), ['quality']);
  assert.deepEqual(visibleModules(['quality'], { quality: false }), []);
  assert.deepEqual(visibleModules(['quality'], {}), []);
  // The owner sees every module, quality included.
  assert.match(appSource, /documents: true, quality: true/);
});

test('the view fetches nothing when the quality module is off', () => {
  assert.match(appSource, /if \(!moduleVisible\(view\)\)/);
  assert.match(appSource, /quality: renderQuality/);
  const start = appSource.indexOf('function renderQuality()');
  const end = appSource.indexOf('async function qualityCompanies(', start);
  assert.ok(start >= 0 && end > start);
  const renderer = appSource.slice(start, end);
  assert.match(renderer, /if \(view !== 'quality' \|\| !moduleVisible\('quality'\)\) return;/);
  assert.ok(renderer.indexOf('moduleVisible') < renderer.indexOf('loadQuality'));
  // The list is online only and never queues a write.
  assert.match(renderer, /offline \|\| !navigator\.onLine/);
  const submit = appSource.slice(appSource.indexOf('async function submitQualityForm('),
    appSource.indexOf('function auditEntityType()'));
  assert.match(submit, /offline \|\| !navigator\.onLine/);
  assert.doesNotMatch(submit, /addOp|queueOp|enqueue/);
  // A stale version reloads the detail instead of retrying the write blindly.
  assert.match(submit, /error\.status === 409/);
  assert.match(submit, /qualityConflictReloaded/);
});

test('the shell ships the module and the version was bumped', () => {
  assert.match(swSource, /'\.\/quality-ui\.mjs'/);
  const swVersion = Number(/const VERSION = 'siteassistant-v15-(\d+)'/.exec(swSource)?.[1]);
  assert.ok(swVersion >= 99, `cache version ${swVersion}`);
});

test('detail resolves references to readable labels and never prints identifiers', () => {
  const uuid = {
    place: '11111111-1111-4111-8111-111111111111',
    asset: '22222222-2222-4222-8222-222222222222',
    revision: '33333333-3333-4333-8333-333333333333',
    author: '44444444-4444-4444-8444-444444444444',
    verifier: '55555555-5555-4555-8555-555555555555',
  };
  const row = ncr({
    status: 'resolution_verified',
    placeId: uuid.place, assetId: uuid.asset, documentRevisionId: uuid.revision,
    resolutionVerifiedById: uuid.verifier, resolutionVerifiedAt: '2026-02-03T09:00:00.000Z',
    resolutionEvidenceNote: 'Synthetic evidence',
    responses: [response({ responseBy: uuid.author })],
  });
  const html = qualityNcrDetailMarkup(row, context('owner', {
    places: [{ id: uuid.place, name: 'Synthetic place', code: 'PL-01' }],
    assets: [{ id: uuid.asset, tag: 'TAG-01', name: 'Synthetic pump' }],
    documents: [{ id: 'doc-1', displayNumber: 'DOC-001',
      revisions: [{ id: uuid.revision, seq: 2, label: 'B' }] }],
    members: [{ user_id: uuid.author, name: 'Synthetic Author' },
      { user_id: uuid.verifier, name: 'Synthetic Verifier' }],
  }));
  assert.ok(html.includes('Synthetic place · PL-01'));
  assert.ok(html.includes('TAG-01 · Synthetic pump'));
  assert.ok(html.includes('DOC-001 · B'));
  assert.ok(html.includes('Synthetic Author'));
  assert.ok(html.includes('Synthetic Verifier'));
  assert.doesNotMatch(html, /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
});

test('missing detail references show the neutral label in both languages', () => {
  const uuid = {
    place: '11111111-1111-4111-8111-111111111111',
    asset: '22222222-2222-4222-8222-222222222222',
    revision: '33333333-3333-4333-8333-333333333333',
    author: '44444444-4444-4444-8444-444444444444',
    verifier: '55555555-5555-4555-8555-555555555555',
  };
  for (const language of ['it', 'en']) {
    const translate = key => messages[language][key] ?? key;
    const row = ncr({
      status: 'resolution_verified',
      placeId: uuid.place, assetId: uuid.asset, documentRevisionId: uuid.revision,
      resolutionVerifiedById: uuid.verifier, resolutionVerifiedAt: '2026-02-03T09:00:00.000Z',
      resolutionEvidenceNote: 'Synthetic evidence',
      responses: [response({ responseBy: uuid.author })],
    });
    const html = qualityNcrDetailMarkup(row, context('owner', { t: translate, language }));
    const neutral = language === 'it' ? 'Non disponibile' : 'Not available';
    assert.equal(messages[language].coreUnknown, neutral);
    assert.ok(html.split(neutral).length - 1 >= 5, language);
    assert.doesNotMatch(html, /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
  }
});

test('formatting helpers do not invent an instant', () => {
  assert.equal(formatQualityInstant(null), '—');
  assert.equal(formatQualityInstant('not-a-date'), '—');
  assert.match(formatQualityInstant('2026-02-01T08:00:00.000Z'), /2026/);
  assert.equal(normalizeQualityNcr(null), null);
  assert.equal(normalizeQualityNcr({ status: 'issued' }).status, 'issued');
});
