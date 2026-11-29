import test from 'node:test';
import assert from 'node:assert/strict';
import { createApi } from '../app/api.mjs';
import { initialView, navGroups } from '../app/domain.mjs';
import { messages } from '../app/i18n.mjs';
import {
  handoverRoleCanEdit, mountHandoverDossiers, renderHandoverDetail, renderHandoverList, renderHandoverRevision,
} from '../app/handover-ui.mjs';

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

const revision = {
  id: 'revision-1', dossier_id: 'dossier-1', revision: 1, status: 'published', title: 'Issued handover',
  intended_use: 'Delivery documentation', excluded_place_ids: ['excluded-place'],
  valid_until: '2027-12-31', completion_due: '2027-06-30',
  content_hash: 'a'.repeat(64), hash_valid: true,
  refs: [
    { id: 'ref-place', ref_kind: 'place', ref_id: 'place-1', label: 'Synthetic room', ref_status: 'archived',
      recorded_path: JSON.stringify([{ id: 'building-1', kind: 'building', name: 'Synthetic building' },
        { id: 'place-1', kind: 'room', name: 'Synthetic room renamed' }]), position: 1 },
    { id: 'ref-document', ref_kind: 'document', ref_id: 'attachment-1', label: 'Synthetic manual.pdf',
      ref_status: 'available', recorded_path: null, position: 2 },
  ],
};
const dossier = {
  id: 'dossier-1', title: 'Synthetic handover', current_revision_id: revision.id,
  revisions: [revision, { ...revision, id: 'revision-2', revision: 2, status: 'draft', title: 'Next draft' }],
};

for (const language of ['it', 'en']) {
  const t = key => messages[language][key] || key;
  test(`handover ${language} renders list, timeline and frozen snapshot`, () => {
    const list = renderHandoverList({
      dossiers: [{ id: dossier.id, title: dossier.title, revision_count: 2, current_revision: revision }],
      canWrite: false, t,
    });
    assert.match(list, new RegExp(`>${messages[language].handoverTitle}<`));
    assert.match(list, /Synthetic handover/);
    assert.match(list, new RegExp(messages[language].handoverDeliveryNotice.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    assert.match(list, new RegExp(messages[language].handoverStatusPublished));

    const detail = renderHandoverDetail({ dossier, selectedRevision: revision, canWrite: false, t });
    assert.match(detail, new RegExp(messages[language].handoverStatusDraft));
    assert.match(detail, new RegExp(messages[language].handoverStatusPublished));
    assert.match(detail, /Synthetic building \/ Synthetic room renamed/);
    assert.match(detail, /Synthetic manual.pdf/);
    assert.match(detail, /available/);
    assert.match(detail, new RegExp(messages[language].handoverHashValid));
    assert.doesNotMatch(detail, /data-handover-form="(?:create|edit|rename|add-ref)/);
    assert.doesNotMatch(detail, /data-handover-action="(?:publish|supersede|remove-ref)"/);
  });
}

test('mutation controls are derived only from edit roles', () => {
  for (const role of ['owner', 'editor', 'demo_user']) assert.equal(handoverRoleCanEdit(role), true);
  for (const role of ['verifier', 'viewer', undefined]) assert.equal(handoverRoleCanEdit(role), false);
  const t = key => messages.it[key] || key;
  const editor = renderHandoverDetail({ dossier, selectedRevision: dossier.revisions[1], canWrite: true, t });
  assert.match(editor, /data-handover-form="create-revision"/);
  assert.match(editor, /data-handover-form="edit-revision"/);
  assert.match(editor, /data-handover-form="add-ref"/);
  assert.match(editor, /data-handover-action="publish"/);
  const viewer = renderHandoverDetail({ dossier, selectedRevision: dossier.revisions[1], canWrite: false, t });
  assert.doesNotMatch(viewer, /data-handover-form="create-revision"/);
  assert.doesNotMatch(viewer, /data-handover-form="edit-revision"/);
  assert.doesNotMatch(viewer, /data-handover-action="publish"/);
  assert.doesNotMatch(editor, /data-handover-action="approve"/);
});

test('handover remount aborts the previous mount without throwing', () => {
  const root = handoverRoot();
  const t = key => messages.it[key] || key;
  const options = { api: {}, site: 'site-1', role: 'viewer', offline: true, t };
  assert.doesNotThrow(() => mountHandoverDossiers(root, options));
  assert.doesNotThrow(() => mountHandoverDossiers(root, options));
  assert.match(root.firstElementChild.innerHTML, /role="status"/);
});

test('a pending handover list render cannot overwrite a newer screen', async () => {
  const root = handoverRoot();
  const pending = Promise.withResolvers();
  const t = key => messages.it[key] || key;
  mountHandoverDossiers(root, {
    api: { listHandoverDossiers: () => pending.promise },
    site: 'site-1', role: 'viewer', t,
  });

  root.innerHTML = '<p data-new-screen>Another screen</p>';
  pending.resolve([{ id: 'dossier-1', title: 'Delayed handover', revision_count: 0 }]);
  await new Promise(resolve => setImmediate(resolve));

  assert.match(root.innerHTML, /data-new-screen/);
  assert.doesNotMatch(root.innerHTML, /Delayed handover/);
});

test('a list-level dossier create error keeps the list rendered', async () => {
  const root = handoverRoot();
  const t = key => messages.it[key] || key;
  mountHandoverDossiers(root, {
    api: {
      listHandoverDossiers: async () => [],
      createHandoverDossier: async () => { throw new Error('create failed'); },
    },
    site: 'site-1', role: 'owner', t,
  });
  await new Promise(resolve => setImmediate(resolve));

  const form = { dataset: { handoverForm: 'create-dossier' }, elements: { title: { value: 'Rejected dossier' } } };
  await root.firstElementChild.onsubmit({ preventDefault() {}, target: { closest: () => form } });
  assert.match(root.innerHTML, /role="alert">create failed/);
  assert.match(root.innerHTML, /data-handover-view="list"/);
});

test('handover is a core site destination and its API client uses site-scoped routes', async () => {
  assert.equal(initialView({ width: 390, hash: '#handover' }), 'handover');
  assert.ok(navGroups({}).find(group => group.label === 'navSite').items.includes('handover'));
  const calls = [];
  const api = createApi({ baseUrl: 'https://example.invalid', fetchImpl: async (url, options = {}) => {
    calls.push([url, options.method ?? 'GET', options.body && JSON.parse(options.body)]);
    return new Response('{}');
  } });
  await api.listHandoverDossiers('site');
  await api.createHandoverDossier('site', { title: 'Dossier' });
  await api.createHandoverRevision('site', 'dossier', { title: 'Issue' });
  await api.addHandoverRef('site', 'dossier', 'revision', { refKind: 'place', refId: 'place' });
  await api.removeHandoverRef('site', 'dossier', 'revision', 'ref');
  await api.publishHandoverRevision('site', 'dossier', 'revision');
  await api.supersedeHandoverRevision('site', 'dossier', 'revision');
  assert.deepEqual(calls, [
    ['https://example.invalid/api/sites/site/handover/dossiers', 'GET', undefined],
    ['https://example.invalid/api/sites/site/handover/dossiers', 'POST', { title: 'Dossier' }],
    ['https://example.invalid/api/sites/site/handover/dossiers/dossier/revisions', 'POST', { title: 'Issue' }],
    ['https://example.invalid/api/sites/site/handover/dossiers/dossier/revisions/revision/refs', 'POST', { refKind: 'place', refId: 'place' }],
    ['https://example.invalid/api/sites/site/handover/dossiers/dossier/revisions/revision/refs/ref', 'DELETE', undefined],
    ['https://example.invalid/api/sites/site/handover/dossiers/dossier/revisions/revision/publish', 'POST', {}],
    ['https://example.invalid/api/sites/site/handover/dossiers/dossier/revisions/revision/supersede', 'POST', {}],
  ]);
});
