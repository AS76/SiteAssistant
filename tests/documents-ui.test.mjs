import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

import { messages } from '../app/i18n.mjs';
import { createApi, documentFromApi } from '../app/api.mjs';
import {
  canEditRevision, canIssueRevision, canUploadRevision, canWrite, documentDetailMarkup, documentListMarkup,
  documentMessageKeys, documentStatusKey, formatDocumentDate, normalizeDocument, revisionActionsMarkup,
  revisionLabelText, revisionStateKey,
} from '../app/documents-ui.mjs';

const appSource = await readFile(new URL('../app/app.mjs', import.meta.url), 'utf8');

const t = key => messages.it[key] ?? key;
const esc = value => String(value ?? '').replace(/[&<>"']/g,
  character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);
const context = (role = 'owner', extra = {}) => ({ role, offline: false, t, esc, language: 'it', ...extra });

const revision = (extra = {}) => ({
  id: 'rev-1', documentId: 'doc-1', seq: 1, label: 'A', title: 'Synthetic revision',
  state: 'draft', issuedBy: null, issuedAt: null, file: null, ...extra,
});
const document = (extra = {}) => ({
  id: 'doc-1', number: 'D-001', displayNumber: 'D-001', title: 'Synthetic drawing',
  category: 'drawing', issuer: 'Synthetic issuer', status: 'active',
  currentRevision: null, revisions: [], ...extra,
});

test('every document i18n key exists in both languages and is not the same string', () => {
  assert.ok(documentMessageKeys.length > 30);
  for (const key of documentMessageKeys) {
    const italian = messages.it[key];
    const english = messages.en[key];
    assert.equal(typeof italian, 'string', `it: ${key}`);
    assert.equal(typeof english, 'string', `en: ${key}`);
    assert.ok(italian.trim().length > 0, `it empty: ${key}`);
    assert.ok(english.trim().length > 0, `en empty: ${key}`);
    assert.notEqual(italian, english, `untranslated: ${key}`);
  }
});

test('the five server error codes are translated and wired in the app', () => {
  for (const key of ['documentsErrorFileRequired', 'documentsErrorAlreadyIssued', 'documentsErrorOutOfOrder',
    'documentsErrorWithdrawn', 'documentsErrorFrozen']) {
    assert.equal(typeof messages.it[key], 'string', key);
    assert.equal(typeof messages.en[key], 'string', key);
  }
  for (const code of ['DOCUMENT_REVISION_FILE_REQUIRED', 'DOCUMENT_REVISION_ALREADY_ISSUED',
    'DOCUMENT_REVISION_OUT_OF_ORDER', 'DOCUMENT_WITHDRAWN', 'DOCUMENT_REVISION_FROZEN']) {
    assert.match(appSource, new RegExp(code), code);
  }
});

test('list rows show number, title, current revision and state with hostile input escaped', () => {
  const current = revision({ seq: 2, label: 'B', state: 'issued', file: { filename: 'synthetic.pdf' } });
  const row = document({
    number: '<b>D-001</b>', displayNumber: undefined, title: '<img src=x onerror=alert(1)>',
    issuer: '<script>alert(1)</script>', currentRevision: current, revisions: [revision(), current],
  });
  const html = documentListMarkup([row], context('viewer'));
  assert.match(html, /&lt;b&gt;D-001&lt;\/b&gt;/);
  assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt;/);
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.doesNotMatch(html, /<img src=x/);
  assert.doesNotMatch(html, /<script>/);
  // The current revision label and its state are both present.
  assert.match(html, /B\s*<span class="badge document-revision-state/);
  assert.match(html, /Emessa/);
  assert.match(html, /Attivo/);
  assert.match(html, /Disegno/);
});

test('an empty register states the empty condition instead of an empty table', () => {
  const html = documentListMarkup([], context('viewer'));
  assert.match(html, /Nessun documento per questo cantiere/);
  assert.doesNotMatch(html, /<table/);
});

test('revision state labels cover draft, issued, superseded and the document withdrawal', () => {
  assert.equal(revisionStateKey('draft'), 'documentsRevisionDraft');
  assert.equal(revisionStateKey('issued'), 'documentsRevisionIssued');
  assert.equal(revisionStateKey('superseded'), 'documentsRevisionSuperseded');
  assert.equal(revisionStateKey('something-else'), 'documentsRevisionUnknown');
  assert.equal(documentStatusKey('active'), 'documentsStatusActive');
  assert.equal(documentStatusKey('withdrawn'), 'documentsStatusWithdrawn');
  const withdrawn = document({
    status: 'withdrawn', withdrawnReason: 'Synthetic withdrawal reason', withdrawnAt: '2026-02-02T09:00:00.000Z',
    revisions: [revision({ state: 'issued' })],
  });
  const html = documentDetailMarkup(withdrawn, context('viewer'));
  assert.match(html, /Ritirato/);
  assert.match(html, /Synthetic withdrawal reason/);
  assert.match(html, /Emessa/);
});

test('only owner and editor write, and never offline', () => {
  for (const role of ['owner', 'editor']) {
    assert.equal(canWrite(role), true, role);
    assert.equal(canWrite(role, true), false, `${role} offline`);
  }
  for (const role of ['viewer', 'verifier', 'demo_user', undefined, '']) {
    assert.equal(canWrite(role), false, String(role));
  }
});

test('issue and withdraw controls are hidden from a viewer and offered to an editor', () => {
  const draft = revision({ file: { filename: 'synthetic.pdf' } });
  const row = document({ revisions: [draft] });
  const viewer = documentDetailMarkup(row, context('viewer'));
  assert.doesNotMatch(viewer, /data-document-form="issue"/);
  assert.doesNotMatch(viewer, /data-document-form="withdraw"/);
  assert.doesNotMatch(viewer, /type="file"/);
  const editor = documentDetailMarkup(row, context('editor'));
  assert.match(editor, /data-document-form="issue"/);
  assert.match(editor, /data-document-form="withdraw"/);
  assert.match(editor, /type="file"/);
});

test('a frozen revision offers no upload, issue or edit; a draft does', () => {
  const issued = revision({ state: 'issued', file: { filename: 'synthetic.pdf' } });
  const actions = revisionActionsMarkup(issued, document({ revisions: [issued] }), context('owner'));
  assert.match(actions, /documents-download/);
  assert.doesNotMatch(actions, /type="file"/);
  assert.doesNotMatch(actions, /data-document-form="issue"/);
  assert.equal(canEditRevision(issued), false);
  assert.equal(canUploadRevision(issued), false);
  assert.equal(canIssueRevision(issued, document({ revisions: [issued] })), false);

  const draft = revision({ state: 'draft', file: { filename: 'synthetic.pdf' } });
  const draftActions = revisionActionsMarkup(draft, document({ revisions: [draft] }), context('owner'));
  assert.match(draftActions, /type="file"/);
  assert.match(draftActions, /data-document-form="issue"/);
  assert.equal(canEditRevision(draft), true);
  assert.equal(canIssueRevision(draft, document({ revisions: [draft] })), true);

  // A draft without a file can be uploaded but not issued: the server requires
  // the evidence first.
  const noFile = revision({ state: 'draft' });
  const noFileActions = revisionActionsMarkup(noFile, document({ revisions: [noFile] }), context('owner'));
  assert.match(noFileActions, /type="file"/);
  assert.doesNotMatch(noFileActions, /data-document-form="issue"/);
  assert.equal(canIssueRevision(noFile, document({ revisions: [noFile] })), false);
  // Only the latest revision can be issued, even when it has a file.
  const older = revision({ seq: 1, state: 'draft', file: { filename: 'old.pdf' } });
  const newer = revision({ id: 'rev-2', seq: 2, state: 'draft', file: { filename: 'new.pdf' } });
  assert.equal(canIssueRevision(older, document({ revisions: [older, newer] })), false);
  assert.equal(canIssueRevision(newer, document({ revisions: [older, newer] })), true);
});

test('offline and withdrawn documents offer no write form, owners included', () => {
  const draft = revision({ file: { filename: 'synthetic.pdf' } });
  const offline = documentDetailMarkup(document({ revisions: [draft] }), context('owner', { offline: true }));
  assert.doesNotMatch(offline, /data-document-form/);
  assert.doesNotMatch(offline, /type="file"/);
  const withdrawn = documentDetailMarkup(document({ status: 'withdrawn', revisions: [draft] }), context('editor'));
  assert.doesNotMatch(withdrawn, /data-document-form/);
});

test('dates are formatted for the interface language and absence stays visible', () => {
  assert.equal(formatDocumentDate(null), '—');
  assert.equal(formatDocumentDate('not-a-date'), '—');
  assert.match(formatDocumentDate('2026-02-01T08:00:00.000Z', 'it'), /2026/);
  assert.match(formatDocumentDate('2026-02-01T08:00:00.000Z', 'en'), /2026/);
});

test('the revision table names its issuer between state and issue date, escaping it', () => {
  const named = revision({
    state: 'issued', issuedByName: '<img src=x onerror=alert(1)>', issuedAt: '2026-02-01T08:00:00.000Z',
  });
  const html = documentDetailMarkup(document({ revisions: [named] }), context('viewer'));
  const headers = [...html.matchAll(/<th scope="col">([\s\S]*?)<\/th>/g)].map(match => match[1].trim());
  assert.ok(headers.indexOf(t('documentsRevisionState')) < headers.indexOf(t('documentsIssuedBy')));
  assert.ok(headers.indexOf(t('documentsIssuedBy')) < headers.indexOf(t('documentsIssuedAt')));
  const cells = [...html.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map(match => match[1].trim());
  // seq, label, state, issuer, issued date, file, actions.
  assert.match(cells[2], /document-revision-state/);
  assert.equal(cells[3], '&lt;img src=x onerror=alert(1)&gt;');
  assert.match(cells[4], /2026/);
  assert.doesNotMatch(html, /<img src=x/);

  const unknown = revision({ id: 'rev-2', seq: 2, issuedByName: null });
  const blank = documentDetailMarkup(document({ revisions: [unknown] }), context('viewer'));
  const blankCells = [...blank.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map(match => match[1].trim());
  assert.equal(blankCells[3], '—');

  assert.equal(normalizeDocument(document({ revisions: [revision({ issued_by_name: 'Synthetic author' })] }))
    .revisions[0].issuedByName, 'Synthetic author');
  assert.equal(normalizeDocument(document({ revisions: [revision({ issuedByName: null })] }))
    .revisions[0].issuedByName, null);
});

test('a revision without a label is identified by its sequence', () => {
  assert.equal(revisionLabelText({ seq: 3, label: null }, t), 'Revisione 3');
  assert.equal(revisionLabelText({ seq: 3, label: 'C' }, t), 'C');
});

test('the API client hits the documented paths and methods with camelCase mapping', async () => {
  const call = async (response, run) => {
    const calls = [];
    const api = createApi({
      baseUrl: 'https://api.example.invalid',
      fetchImpl: async (url, options = {}) => {
        calls.push({ url, options, body: options.body ? JSON.parse(options.body) : undefined });
        return Response.json(response);
      },
    });
    const result = await run(api);
    return { calls, result };
  };

  const list = await call([], api => api.listDocuments('site-1'));
  assert.equal(list.calls[0].url, 'https://api.example.invalid/api/documents?site_id=site-1&limit=500');
  assert.equal(list.calls[0].options.method, undefined);

  const created = await call({ id: 'doc-1', site_id: 'site-1', number: 'D-001', title: 'T', category: 'drawing', issuer: 'I' },
    api => api.createDocument({ siteId: 'site-1', number: 'D-001', title: 'T', category: 'drawing', issuer: 'I' }));
  assert.equal(created.calls[0].url, 'https://api.example.invalid/api/documents');
  assert.equal(created.calls[0].options.method, 'POST');
  assert.deepEqual(created.calls[0].body, {
    site_id: 'site-1', number: 'D-001', title: 'T', category: 'drawing', issuer: 'I',
  });
  assert.equal(created.result.siteId, 'site-1');

  const read = await call({ id: 'doc-1', site_id: 'site-1', revisions: [] }, api => api.getDocument('doc-1'));
  assert.equal(read.calls[0].url, 'https://api.example.invalid/api/documents/doc-1');
  assert.equal(read.calls[0].options.method, undefined);

  const added = await call({ id: 'rev-2', document_id: 'doc-1', seq: 2 }, api => api.addDocumentRevision('doc-1', {
    label: 'B', title: 'Synthetic', note: 'Note', supersedesRevisionId: 'rev-1',
  }));
  assert.equal(added.calls[0].url, 'https://api.example.invalid/api/documents/doc-1/revisions');
  assert.equal(added.calls[0].options.method, 'POST');
  assert.deepEqual(added.calls[0].body,
    { label: 'B', title: 'Synthetic', note: 'Note', supersedes_revision_id: 'rev-1' });
  assert.equal(added.result.documentId, 'doc-1');

  const issued = await call({ id: 'rev-2', document_id: 'doc-1', seq: 2, state: 'issued' },
    api => api.issueDocumentRevision('rev-2', { note: 'Issue note' }));
  assert.equal(issued.calls[0].url, 'https://api.example.invalid/api/documents/revisions/rev-2/issue');
  assert.equal(issued.calls[0].options.method, 'POST');
  assert.deepEqual(issued.calls[0].body, { note: 'Issue note' });

  const withdrawn = await call({ id: 'doc-1', site_id: 'site-1', status: 'withdrawn' },
    api => api.withdrawDocument('doc-1', 'Synthetic reason'));
  assert.equal(withdrawn.calls[0].url, 'https://api.example.invalid/api/documents/doc-1/withdraw');
  assert.deepEqual(withdrawn.calls[0].body, { reason: 'Synthetic reason' });
  assert.equal(withdrawn.result.status, 'withdrawn');

  const upload = { filename: 'synthetic.pdf', content_type: 'application/pdf', data_base64: 'JVBERi0=' };
  const uploaded = await call({ id: 'file-1', filename: 'synthetic.pdf', mime: 'application/pdf' },
    api => api.uploadDocumentRevisionFile('rev-2', upload));
  assert.equal(uploaded.calls[0].url, 'https://api.example.invalid/api/documents/revisions/rev-2/attachment');
  assert.equal(uploaded.calls[0].options.method, 'POST');
  assert.deepEqual(uploaded.calls[0].body, upload);
  assert.equal(uploaded.result.filename, 'synthetic.pdf');

  const helper = createApi({ baseUrl: 'https://api.example.invalid/', fetchImpl: async () => Response.json({}) });
  assert.equal(helper.documentRevisionFileUrl('rev-2'),
    'https://api.example.invalid/api/documents/revisions/rev-2/attachment');
});

test('the API mapping lifts revisions and the current revision out of snake_case', () => {
  const mapped = documentFromApi({
    id: 'doc-1', site_id: 'site-1', current_revision_id: 'rev-2',
    current_revision: { id: 'rev-2', document_id: 'doc-1', seq: 2, label: 'B', state: 'issued', issued_by: 'user-1',
      file: { id: 'file-1', filename: 'synthetic.pdf', mime: 'application/pdf', size: 12 } },
    revisions: [{ id: 'rev-1', document_id: 'doc-1', seq: 1, state: 'superseded' }],
  });
  assert.equal(mapped.siteId, 'site-1');
  assert.equal(mapped.currentRevisionId, 'rev-2');
  assert.equal(mapped.currentRevision.state, 'issued');
  assert.equal(mapped.currentRevision.issuedBy, 'user-1');
  assert.equal(mapped.currentRevision.file.filename, 'synthetic.pdf');
  assert.equal(mapped.revisions[0].documentId, 'doc-1');
  assert.equal(normalizeDocument(mapped).currentRevision.seq, 2);
});

test('without the documents module the Core detail offers consultation only', () => {
  // S4-I2: canWrite also needs the Document Control grant; with control off an
  // editor keeps the list, the detail and the download, but no write form.
  assert.equal(canWrite('editor', false, false), false);
  assert.equal(canWrite('editor', false, true), true);
  const draft = revision({ file: { filename: 'synthetic.pdf' } });
  const row = document({ revisions: [draft] });
  const core = documentDetailMarkup(row, context('editor', { control: false }));
  assert.match(core, /documents-download/);
  assert.doesNotMatch(core, /data-document-form="issue"/);
  assert.doesNotMatch(core, /data-document-form="withdraw"/);
  assert.doesNotMatch(core, /data-document-form="revision"/);
  assert.doesNotMatch(core, /type="file"/);
  const actions = revisionActionsMarkup(draft, row, context('editor', { control: false }));
  assert.match(actions, /documents-download/);
  assert.doesNotMatch(actions, /type="file"/);
});

test('the documents view is navigable without the module and control UI is gated', () => {
  // The dispatcher still refuses hidden views, but documents is visibleModules
  // unconditional now: the renderer fetches the Core consultation list and the
  // create/write paths require the raw documentsControl grant.
  assert.match(appSource, /if \(!moduleVisible\(view\)\)/);
  assert.match(appSource, /documents: renderDocuments/);
  const start = appSource.indexOf('function renderDocuments()');
  const end = appSource.indexOf('function showDocumentCreate()', start);
  assert.ok(start > 0 && end > start);
  const renderer = appSource.slice(start, end);
  assert.match(renderer, /if \(view !== 'documents'\) return;/);
  assert.match(renderer, /documentsControl\(\)/);
  assert.ok(renderer.indexOf('loadDocuments') > 0);
  assert.match(appSource, /const documentsControl = \(targetSiteId = siteId\) => \{/);
  assert.match(appSource, /grants\?\.documents === true \|\| grants\?\.documents === 1/);
  // Correspondence stays behind the raw grant, not the consultation view.
  const corrStart = appSource.indexOf('function renderCorrespondence()');
  const corrEnd = appSource.indexOf('function correspondenceViewContext()', corrStart);
  assert.ok(corrStart > 0);
  assert.match(appSource.slice(corrStart, corrStart + 600), /!documentsControl\(\)\) return;/);
  assert.ok(corrEnd === -1 || corrEnd > corrStart);
});
