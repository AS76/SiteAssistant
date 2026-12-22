import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createApi, ApiError } from '../app/api.mjs';
import { messages } from '../app/i18n.mjs';
import { mountHandoverDossiers, renderHandoverDetail } from '../app/handover-ui.mjs';

const appSource = await readFile(new URL('../app/app.mjs', import.meta.url), 'utf8');
const cssSource = await readFile(new URL('../app/styles.css', import.meta.url), 'utf8');

const t = language => key => messages[language][key] || key;

const revision = {
  id: 'revision-1', dossier_id: 'dossier-1', revision: 1, status: 'published', title: 'Issued handover',
  intended_use: 'Delivery documentation', excluded_place_ids: [], valid_until: '2027-12-31',
  completion_due: '2027-06-30', content_hash: 'a'.repeat(64), hash_valid: true, refs: [],
};
const draft = {
  ...revision, id: 'revision-2', revision: 2, status: 'draft', title: 'Next draft', content_hash: null,
  hash_valid: null,
};
const dossier = {
  id: 'dossier-1', title: 'Synthetic handover', current_revision_id: revision.id,
  revisions: [revision, draft],
};
const sha256 = 'b'.repeat(64);

const exportKeys = [
  'handoverExportTitle', 'handoverExportNotice', 'handoverExportAction', 'handoverExportPreparing',
  'handoverExportNoRevisions', 'handoverExportDraft', 'handoverExportSuccess', 'handoverExportFilename',
  'handoverExportSha256', 'handoverExportGeneratedAt', 'handoverExportTooLarge', 'handoverExportStorage',
  'handoverExportAudit', 'handoverExportDossierGone', 'handoverExportRevisionGone',
];

function buttonTag(html) {
  return /<button[^>]*data-handover-action="export"[^>]*>/.exec(html)?.[0] || '';
}

test('handover export strings exist in Italian and English', () => {
  for (const key of exportKeys) {
    for (const language of ['it', 'en']) {
      assert.equal(typeof messages[language][key], 'string', `${language}: ${key}`);
      assert.ok(messages[language][key].trim().length > 0, `${language} empty: ${key}`);
    }
    assert.notEqual(messages.it[key], messages.en[key], `untranslated: ${key}`);
  }
  assert.equal(messages.it.handoverExportAction, 'Scarica dossier');
  assert.equal(messages.en.handoverExportAction, 'Export dossier');
  assert.equal(messages.it.handoverExportPreparing, 'Preparazione…');
  assert.equal(messages.it.handoverExportDraft,
    'La revisione è in bozza: pubblica o seleziona una revisione pubblicata');
});

for (const language of ['it', 'en']) {
  test(`handover export action is visible to a viewer and targets the selected revision (${language})`, () => {
    const html = renderHandoverDetail({ dossier, selectedRevision: revision, canWrite: false, t: t(language) });
    assert.match(html, /data-handover-export/);
    assert.match(html, /data-export-revision="revision-1"/);
    assert.ok(html.includes(messages[language].handoverExportAction));
    const button = buttonTag(html);
    assert.ok(button, 'export button rendered');
    assert.doesNotMatch(button, /\bdisabled\b/);
    assert.match(html, /aria-live="polite"/);
    assert.doesNotMatch(html, /data-handover-form="(?:create|edit|rename|add-ref)/);
  });
}

test('handover export falls back to the current published revision when none is selected', () => {
  const html = renderHandoverDetail({ dossier, selectedRevision: null, canWrite: false, t: t('en') });
  assert.match(html, /data-export-revision="revision-1"/);
  assert.doesNotMatch(buttonTag(html), /\bdisabled\b/);
});

test('handover export is disabled with a hint for a draft selection or when no revision is eligible', () => {
  const draftHtml = renderHandoverDetail({ dossier, selectedRevision: draft, canWrite: true, t: t('it') });
  assert.match(draftHtml, /data-export-status="unavailable"/);
  assert.match(buttonTag(draftHtml), /\bdisabled\b/);
  assert.match(draftHtml, /data-handover-export-hint/);
  assert.ok(draftHtml.includes(messages.it.handoverExportDraft));

  const empty = { id: 'dossier-2', title: 'Empty dossier', current_revision_id: null, revisions: [] };
  const emptyHtml = renderHandoverDetail({ dossier: empty, selectedRevision: null, canWrite: true, t: t('en') });
  assert.match(emptyHtml, /data-export-status="unavailable"/);
  assert.match(buttonTag(emptyHtml), /\bdisabled\b/);
  assert.ok(emptyHtml.includes(messages.en.handoverExportNoRevisions));
});

test('handover export result shows filename, SHA-256 and generation date', () => {
  const html = renderHandoverDetail({
    dossier, selectedRevision: revision, canWrite: false, t: t('it'),
    exportState: { loading: false, result: {
      filename: 'handover-dossier-1-it.zip', sha256, generatedAt: '2026-12-22T10:00:00.000Z',
    } },
  });
  assert.match(html, /data-handover-export-success/);
  assert.ok(html.includes('handover-dossier-1-it.zip'));
  assert.ok(html.includes(sha256));
  assert.match(html, /<code[^>]*data-handover-export-sha[^>]*>/);
  assert.match(html, /2026-12-22 10:00:00 UTC/);
  assert.match(cssSource, /\.handover-export-sha\s*\{[^}]*user-select:\s*all/);
  assert.match(cssSource, /\.handover-export-actions button\s*\{[^}]*min-height:\s*44px/);
});

test('handover export loading state disables the action and uses the preparing label', () => {
  const html = renderHandoverDetail({
    dossier, selectedRevision: revision, canWrite: false, t: t('en'),
    exportState: { loading: true, result: null, error: null },
  });
  assert.match(html, /data-export-status="loading"/);
  assert.ok(html.includes(messages.en.handoverExportPreparing));
  assert.match(buttonTag(html), /\bdisabled\b/);
  assert.match(buttonTag(html), /aria-busy="true"/);
});

test('the API client requests the ZIP export with language and optional revision and reads headers', async () => {
  const calls = [];
  const api = createApi({
    baseUrl: 'https://example.invalid',
    fetchImpl: async (url, options = {}) => {
      calls.push({ url, options });
      return new Response(new Blob(['synthetic zip']), {
        status: 200,
        headers: {
          'Content-Type': 'application/zip',
          'Content-Disposition': 'attachment; filename="handover-dossier-1-en.zip"',
          'X-Export-SHA256': sha256,
          'X-Export-Generated-At': '2026-12-22T10:00:00.000Z',
        },
      });
    },
  });
  const exported = await api.exportHandoverDossier('site-1', 'dossier-1', {
    language: 'en', revisionId: 'revision-1',
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url,
    'https://example.invalid/api/sites/site-1/handover/dossiers/dossier-1/export?lang=en&revisionId=revision-1');
  assert.equal(calls[0].options.method, undefined);
  assert.equal(calls[0].options.credentials, 'include');
  assert.match(exported.blob.type, /zip/);
  assert.equal(exported.filename, 'handover-dossier-1-en.zip');
  assert.equal(exported.sha256, sha256);
  assert.equal(exported.generatedAt, '2026-12-22T10:00:00.000Z');

  await api.exportHandoverDossier('site-1', 'dossier-1', { language: 'it' });
  assert.equal(calls[1].url,
    'https://example.invalid/api/sites/site-1/handover/dossiers/dossier-1/export?lang=it');
});

test('the API client surfaces a draft export 409 without retrying', async () => {
  let calls = 0;
  const api = createApi({
    baseUrl: 'https://example.invalid',
    fetchImpl: async () => {
      calls += 1;
      return new Response(JSON.stringify({
        error: 'Only a published revision can be exported.', code: 'HANDOVER_REVISION_NOT_PUBLISHED',
      }), { status: 409, headers: { 'Content-Type': 'application/json' } });
    },
  });
  await assert.rejects(
    () => api.exportHandoverDossier('site-1', 'dossier-1', { language: 'it', revisionId: 'revision-2' }),
    error => error instanceof ApiError && error.status === 409 && error.code === 'HANDOVER_REVISION_NOT_PUBLISHED',
  );
  assert.equal(calls, 1);
});

test('export error codes are mapped to readable localized messages', () => {
  for (const [code, key] of [
    ['HANDOVER_REVISION_NOT_PUBLISHED', 'handoverExportDraft'],
    ['HANDOVER_EXPORT_TOO_LARGE', 'handoverExportTooLarge'],
    ['STORAGE_UNAVAILABLE', 'handoverExportStorage'],
    ['AUDIT_UNAVAILABLE', 'handoverExportAudit'],
    ['HANDOVER_DOSSIER_NOT_FOUND', 'handoverExportDossierGone'],
    ['HANDOVER_REVISION_NOT_FOUND', 'handoverExportRevisionGone'],
  ]) {
    assert.match(appSource, new RegExp(`${code}: '${key}'`));
  }
});

function handoverRoot() {
  let current = null;
  const root = {
    isConnected: true,
    get firstElementChild() { return current; },
    get innerHTML() { return current?.innerHTML || ''; },
    set innerHTML(value) {
      const element = { innerHTML: value, onclick: null, onsubmit: null, querySelector: () => null };
      Object.defineProperty(element, 'isConnected', { get: () => root.isConnected && current === element });
      current = element;
    },
  };
  root.innerHTML = '';
  return root;
}

const flush = () => new Promise(resolve => setImmediate(resolve));

function exportApi(overrides = {}) {
  return {
    listHandoverDossiers: async () => [{ id: dossier.id, title: dossier.title, revision_count: 2,
      current_revision: { id: revision.id, revision: 1, status: 'published', title: revision.title,
        content_hash: revision.content_hash } }],
    getHandoverDossier: async () => dossier,
    getHandoverRevision: async () => revision,
    getHandoverAttestations: async () => null,
    listHandoverReleases: async () => ({ decisions: [] }),
    getHandoverReleaseState: async () => null,
    listHandoverExecutionLinks: async () => ({ links: [] }),
    listPlaces: async () => [], listAssets: async () => [], listAttachments: async () => [],
    exportHandoverDossier: async () => ({ blob: new Blob(['zip']), filename: 'handover-dossier-1-it.zip',
      sha256, generatedAt: '2026-12-22T10:00:00.000Z' }),
    ...overrides,
  };
}

const exportClick = () => ({ target: { closest: () => ({ dataset: { handoverAction: 'export' } }) } });

test('mounting the dossier exports with a loading state, downloads the ZIP and shows the SHA-256', async () => {
  const pending = Promise.withResolvers();
  const calls = [];
  const api = exportApi({
    exportHandoverDossier: async (...args) => { calls.push(args); return pending.promise; },
  });
  const originalDocument = globalThis.document;
  const createDescriptor = Object.getOwnPropertyDescriptor(URL, 'createObjectURL');
  const revokeDescriptor = Object.getOwnPropertyDescriptor(URL, 'revokeObjectURL');
  const anchors = [], revoked = [], created = [];
  Object.defineProperty(URL, 'createObjectURL', {
    configurable: true, writable: true, value: blob => { created.push(blob); return 'blob:synthetic-export'; },
  });
  Object.defineProperty(URL, 'revokeObjectURL', {
    configurable: true, writable: true, value: url => { revoked.push(url); },
  });
  globalThis.document = { createElement: tag => ({
    tag, href: '', download: '', click() { anchors.push({ href: this.href, download: this.download }); },
  }) };
  try {
    const root = handoverRoot();
    mountHandoverDossiers(root, { api, site: 'site-1', role: 'viewer', language: 'it', t: t('it') });
    await flush();
    await root.firstElementChild.onclick({ target: { closest: () => ({ dataset: { handoverAction: 'open', id: dossier.id } }) } });
    await flush();
    assert.match(root.innerHTML, /data-handover-action="export"/);

    const click = root.firstElementChild.onclick(exportClick());
    await flush();
    assert.match(root.innerHTML, /data-export-status="loading"/);
    assert.ok(root.innerHTML.includes(messages.it.handoverExportPreparing));
    assert.match(buttonTag(root.innerHTML), /\bdisabled\b/);
    assert.deepEqual(calls[0], ['site-1', 'dossier-1', { language: 'it', revisionId: 'revision-1' }]);

    pending.resolve({ blob: new Blob(['zip']), filename: 'handover-dossier-1-it.zip',
      sha256, generatedAt: '2026-12-22T10:00:00.000Z' });
    await click;
    await flush();
    assert.equal(anchors.length, 1);
    assert.equal(anchors[0].href, 'blob:synthetic-export');
    assert.equal(anchors[0].download, 'handover-dossier-1-it.zip');
    assert.deepEqual(revoked, ['blob:synthetic-export']);
    assert.equal(created.length, 1);
    assert.match(root.innerHTML, /data-handover-export-success/);
    assert.ok(root.innerHTML.includes('handover-dossier-1-it.zip'));
    assert.ok(root.innerHTML.includes(sha256));
    assert.match(root.innerHTML, /data-handover-export-sha/);
    assert.match(root.innerHTML, /2026-12-22 10:00:00 UTC/);
  } finally {
    if (originalDocument === undefined) delete globalThis.document;
    else globalThis.document = originalDocument;
    if (createDescriptor) Object.defineProperty(URL, 'createObjectURL', createDescriptor);
    else delete URL.createObjectURL;
    if (revokeDescriptor) Object.defineProperty(URL, 'revokeObjectURL', revokeDescriptor);
    else delete URL.revokeObjectURL;
  }
});

test('switching revision disables export and ignores an in-flight export from the previous revision', async () => {
  const exportPending = Promise.withResolvers();
  const switchPending = Promise.withResolvers();
  const second = { ...revision, id: 'revision-2', revision: 2, title: 'Second issued handover' };
  const twoRevisions = { ...dossier, revisions: [revision, second] };
  const calls = [];
  const api = exportApi({
    getHandoverDossier: async () => twoRevisions,
    getHandoverRevision: async (_site, _dossierId, id) => id === second.id ? switchPending.promise : revision,
    exportHandoverDossier: async (...args) => { calls.push(args); return exportPending.promise; },
  });
  const originalDocument = globalThis.document;
  const createDescriptor = Object.getOwnPropertyDescriptor(URL, 'createObjectURL');
  const revokeDescriptor = Object.getOwnPropertyDescriptor(URL, 'revokeObjectURL');
  const anchors = [], revoked = [];
  Object.defineProperty(URL, 'createObjectURL', {
    configurable: true, writable: true, value: () => 'blob:synthetic-export',
  });
  Object.defineProperty(URL, 'revokeObjectURL', {
    configurable: true, writable: true, value: url => { revoked.push(url); },
  });
  globalThis.document = { createElement: tag => ({
    tag, href: '', download: '', click() { anchors.push({ href: this.href, download: this.download }); },
  }) };
  try {
    const root = handoverRoot();
    mountHandoverDossiers(root, { api, site: 'site-1', role: 'viewer', language: 'it', t: t('it') });
    await flush();
    await root.firstElementChild.onclick({ target: { closest: () => ({ dataset: { handoverAction: 'open', id: dossier.id } }) } });
    await flush();
    assert.match(root.innerHTML, /data-export-revision="revision-1"/);

    const exportPromise = root.firstElementChild.onclick(exportClick());
    await flush();
    assert.equal(calls.length, 1);
    assert.match(root.innerHTML, /data-export-status="loading"/);

    const switchClick = root.firstElementChild.onclick({
      target: { closest: () => ({ dataset: { handoverAction: 'open-revision', id: second.id } }) },
    });
    await flush();
    assert.match(buttonTag(root.innerHTML), /\bdisabled\b/);

    await root.firstElementChild.onclick(exportClick());
    await flush();
    assert.equal(calls.length, 1, 'export cannot start while the revision switch is pending');

    switchPending.resolve(second);
    await switchClick;
    await flush();
    assert.match(root.innerHTML, /data-handover-revision="revision-2"/);
    assert.match(root.innerHTML, /data-export-revision="revision-2"/);
    assert.doesNotMatch(buttonTag(root.innerHTML), /\bdisabled\b/);
    assert.doesNotMatch(root.innerHTML, /data-handover-export-success/);

    exportPending.resolve({ blob: new Blob(['zip']), filename: 'handover-dossier-1-it.zip',
      sha256, generatedAt: '2026-12-22T10:00:00.000Z' });
    await exportPromise;
    await flush();
    assert.equal(anchors.length, 0);
    assert.deepEqual(revoked, []);
    assert.doesNotMatch(root.innerHTML, /data-handover-export-success/);
    assert.doesNotMatch(root.innerHTML, /handover-dossier-1-it\.zip/);
    assert.ok(!root.innerHTML.includes(sha256));
    assert.match(root.innerHTML, /data-export-revision="revision-2"/);
  } finally {
    if (originalDocument === undefined) delete globalThis.document;
    else globalThis.document = originalDocument;
    if (createDescriptor) Object.defineProperty(URL, 'createObjectURL', createDescriptor);
    else delete URL.createObjectURL;
    if (revokeDescriptor) Object.defineProperty(URL, 'revokeObjectURL', revokeDescriptor);
    else delete URL.revokeObjectURL;
  }
});

test('a draft export 409 shows the localized draft message and is not retried', async () => {
  let calls = 0;
  const api = exportApi({
    exportHandoverDossier: async () => {
      calls += 1;
      throw new ApiError('Only a published revision can be exported.', {
        status: 409, code: 'HANDOVER_REVISION_NOT_PUBLISHED',
      });
    },
  });
  const root = handoverRoot();
  mountHandoverDossiers(root, { api, site: 'site-1', role: 'viewer', language: 'it', t: t('it'),
    errorMessage: () => 'generic-mapped-error' });
  await flush();
  await root.firstElementChild.onclick({ target: { closest: () => ({ dataset: { handoverAction: 'open', id: dossier.id } }) } });
  await flush();
  await root.firstElementChild.onclick(exportClick());
  await flush();
  assert.equal(calls, 1);
  assert.match(root.innerHTML, /data-handover-export-error/);
  assert.ok(root.innerHTML.includes('La revisione è in bozza: pubblica o seleziona una revisione pubblicata'));
  assert.doesNotMatch(root.innerHTML, /generic-mapped-error/);
});

test('export failures other than a draft use the provided errorMessage callback', async () => {
  const seen = [];
  const api = exportApi({
    exportHandoverDossier: async () => {
      throw new ApiError('Export exceeds limits.', { status: 413, code: 'HANDOVER_EXPORT_TOO_LARGE' });
    },
  });
  const root = handoverRoot();
  mountHandoverDossiers(root, { api, site: 'site-1', role: 'viewer', language: 'en', t: t('en'),
    errorMessage: error => { seen.push(error.code); return 'Localized export failure'; } });
  await flush();
  await root.firstElementChild.onclick({ target: { closest: () => ({ dataset: { handoverAction: 'open', id: dossier.id } }) } });
  await flush();
  await root.firstElementChild.onclick(exportClick());
  await flush();
  assert.deepEqual(seen, ['HANDOVER_EXPORT_TOO_LARGE']);
  assert.match(root.innerHTML, /data-handover-export-error/);
  assert.ok(root.innerHTML.includes('Localized export failure'));
});
