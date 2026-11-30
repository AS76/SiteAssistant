import test from 'node:test';
import assert from 'node:assert/strict';
import { createApi } from '../app/api.mjs';
import { messages } from '../app/i18n.mjs';
import {
  mountHandoverDossiers, renderHandoverAttestations, renderHandoverDetail,
} from '../app/handover-ui.mjs';

const revision = {
  id: 'revision-1', dossier_id: 'dossier-1', revision: 1, status: 'published', title: 'Issued handover',
  intended_use: 'Delivery documentation', excluded_place_ids: [], valid_until: '2027-12-31', completion_due: '2027-06-30',
  content_hash: 'a'.repeat(64), hash_valid: true, refs: [],
};
const dossier = { id: 'dossier-1', title: 'Synthetic handover', current_revision_id: revision.id, revisions: [revision] };
const attestationSet = {
  revision_id: revision.id, dossier_id: dossier.id, revision_number: 1, revision_status: 'published',
  revision_content_hash: revision.content_hash, required_signatories: 2, attested_count: 1, complete: false,
  attestations: [{
    id: 'attestation-1', position: 1, text: 'Delivery attested.', attested_at: '2030-02-01T10:00:00.000Z',
    attestation_hash: 'b'.repeat(64), hash_valid: true, authority_role: 'verifier', delegation_id: null,
    application_role: 'owner', person: { id: 'person-1', label: 'Example holder', company: { id: 'company-1', label: 'Example Company' } },
    holder: { personId: 'person-1', label: 'Example holder' }, delegation: null, reauthenticated_at: '2030-02-01T09:59:00.000Z',
  }],
  authorities: [{
    authorityRoleId: 'grant-1', role: 'verifier', delegationId: null, accountLinkId: 'link-1',
    holder: { personId: 'person-1', label: 'Example holder' },
  }, {
    authorityRoleId: 'grant-1', role: 'verifier', delegationId: 'delegation-1', accountLinkId: 'link-2',
    holder: { personId: 'person-1', label: 'Example holder' },
  }],
};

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

for (const language of ['it', 'en']) {
  const t = key => messages[language][key] || key;
  test(`handover attestations ${language} render identity, authority, revision hash and the legal notice`, () => {
    const html = renderHandoverAttestations({ set: attestationSet, canWrite: false, t });
    assert.match(html, new RegExp(messages[language].handoverAttestations));
    assert.match(html, new RegExp(messages[language].attestationNotice.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    assert.match(html, /Example holder/);
    assert.match(html, /Example Company/);
    assert.match(html, new RegExp(messages[language].attestationAuthorityVerifier));
    assert.match(html, /b{64}/);
    assert.match(html, new RegExp(messages[language].attestationHashValid));
    assert.match(html, /data-handover-form="attest"/);
    assert.match(html, /delegated by|per delega di/);
    assert.doesNotMatch(html, /data-handover-form="attestation-requirement"/);
    assert.doesNotMatch(html, /data-handover-action="(?:publish|supersede)"/);
  });
}

test('attestation controls follow the requirement, the authority set and the revision status', () => {
  const t = key => messages.it[key] || key;
  const empty = { ...attestationSet, attested_count: 0, attestations: [], required_signatories: 1 };
  assert.match(renderHandoverAttestations({ set: empty, canWrite: true, t }),
    /data-handover-form="attestation-requirement"/);
  assert.match(renderHandoverAttestations({ set: empty, canWrite: false, t }), /data-handover-form="attest"/);

  const complete = { ...attestationSet, complete: true, attested_count: 2, authorities: [] };
  const completeHtml = renderHandoverAttestations({ set: complete, canWrite: true, t });
  assert.match(completeHtml, new RegExp(messages.it.attestationComplete));
  assert.doesNotMatch(completeHtml, /data-handover-form="attest"/);
  assert.doesNotMatch(completeHtml, /data-handover-form="attestation-requirement"/);

  const noAuthority = renderHandoverAttestations({ set: { ...empty, authorities: [] }, canWrite: false, t });
  assert.match(noAuthority, new RegExp(messages.it.attestationNoAuthority));
  assert.doesNotMatch(noAuthority, /data-handover-form="attest"/);

  const superseded = renderHandoverAttestations({ set: { ...empty, revision_status: 'superseded' }, canWrite: true, t });
  assert.doesNotMatch(superseded, /data-handover-form="(?:attest|attestation-requirement)"/);
  assert.equal(renderHandoverAttestations({ set: null, t }), '');
});

test('the dossier detail includes the attestation section only when the set is loaded', () => {
  const t = key => messages.it[key] || key;
  assert.match(renderHandoverDetail({ dossier, selectedRevision: revision, canWrite: false, attestationSet, t }),
    /data-handover-attestations/);
  assert.doesNotMatch(renderHandoverDetail({ dossier, selectedRevision: revision, canWrite: false, t }),
    /data-handover-attestations/);
});

test('the API client exposes re-authentication and revision-scoped attestation routes', async () => {
  const calls = [];
  const api = createApi({ baseUrl: 'https://example.invalid', fetchImpl: async (url, options = {}) => {
    calls.push([url, options.method ?? 'GET', options.headers?.['Idempotency-Key'], options.body && JSON.parse(options.body)]);
    return new Response('{}');
  } });
  await api.reauthenticate({ password: 'Synthetic-test-password!' });
  await api.getHandoverAttestations('site', 'dossier', 'revision');
  await api.attestHandoverRevision('site', 'dossier', 'revision', { authorityRoleId: 'grant', text: 'Attested.' }, 'key-1');
  await api.setHandoverAttestationRequirement('site', 'dossier', 'revision', { requiredSignatories: 2 });
  assert.deepEqual(calls, [
    ['https://example.invalid/api/auth/reauthenticate', 'POST', undefined, { password: 'Synthetic-test-password!' }],
    ['https://example.invalid/api/sites/site/handover/dossiers/dossier/revisions/revision/attestations', 'GET', undefined, undefined],
    ['https://example.invalid/api/sites/site/handover/dossiers/dossier/revisions/revision/attestations', 'POST', 'key-1',
      { authorityRoleId: 'grant', text: 'Attested.' }],
    ['https://example.invalid/api/sites/site/handover/dossiers/dossier/revisions/revision/attestation-requirement', 'PUT', undefined,
      { requiredSignatories: 2 }],
  ]);
});

test('mounting the dossier re-authenticates before attesting and reuses the idempotency key', async () => {
  const t = key => messages.it[key] || key;
  const submitted = [];
  let currentSet = attestationSet;
  const api = {
    listHandoverDossiers: async () => [{ id: dossier.id, title: dossier.title, revision_count: 1,
      current_revision: { id: revision.id, revision: 1, status: 'published', title: revision.title, content_hash: revision.content_hash } }],
    getHandoverDossier: async () => dossier,
    getHandoverRevision: async () => revision,
    getHandoverAttestations: async () => currentSet,
    reauthenticate: async () => ({ reauthenticated_at: '2030-02-01T10:00:00.000Z' }),
    attestHandoverRevision: async (site, dossierId, revisionId, body, key) => {
      submitted.push({ site, dossierId, revisionId, body, key });
      currentSet = { ...currentSet, attested_count: 2, complete: true, authorities: [] };
      return currentSet;
    },
    setHandoverAttestationRequirement: async () => currentSet,
    listPlaces: async () => [], listAssets: async () => [], listAttachments: async () => [],
  };
  const root = handoverRoot();
  mountHandoverDossiers(root, { api, site: 'site-1', role: 'owner', t });
  await flush();
  await root.firstElementChild.onclick({ target: { closest: () => ({ dataset: { handoverAction: 'open', id: dossier.id } }) } });
  await flush();
  assert.match(root.innerHTML, /data-handover-attestations/);

  const form = { dataset: { handoverForm: 'attest' }, elements: {
    authority: { value: 'grant-1:delegation-1' }, text: { value: 'Delivery attested.' }, password: { value: 'Synthetic-test-password!' },
  } };
  const submit = element => element.onsubmit({ preventDefault() {}, target: { closest: () => form } });
  await submit(root.firstElementChild);
  await flush();
  assert.equal(submitted.length, 1);
  assert.deepEqual(submitted[0], {
    site: 'site-1', dossierId: dossier.id, revisionId: revision.id, key: submitted[0].key,
    body: { authorityRoleId: 'grant-1', delegationId: 'delegation-1', text: 'Delivery attested.',
      revisionContentHash: revision.content_hash },
  });
  assert.match(submitted[0].key, /^[0-9a-f-]{36}$/);
  await submit(root.firstElementChild);
  assert.equal(submitted.length, 2);
  assert.equal(submitted[1].key, submitted[0].key);

  form.elements.text.value = 'Different text.';
  await submit(root.firstElementChild);
  assert.equal(submitted.length, 3);
  assert.notEqual(submitted[2].key, submitted[0].key);
});

test('a lost attestation response re-renders the form but the retry keeps the same key', async () => {
  const t = key => messages.it[key] || key;
  const keys = [];
  let failNext = true;
  const api = {
    listHandoverDossiers: async () => [{ id: dossier.id, title: dossier.title, revision_count: 1,
      current_revision: { id: revision.id, revision: 1, status: 'published', title: revision.title, content_hash: revision.content_hash } }],
    getHandoverDossier: async () => dossier,
    getHandoverRevision: async () => revision,
    getHandoverAttestations: async () => attestationSet,
    reauthenticate: async () => ({ reauthenticated_at: '2030-02-01T10:00:00.000Z' }),
    attestHandoverRevision: async (site, dossierId, revisionId, body, key) => {
      keys.push(key);
      // The server records the attestation and the response is lost on the way back.
      if (failNext) { failNext = false; throw new Error('apiUnavailable'); }
      return { ...attestationSet, attested_count: 2, complete: true, authorities: [] };
    },
    setHandoverAttestationRequirement: async () => attestationSet,
    listPlaces: async () => [], listAssets: async () => [], listAttachments: async () => [],
  };
  const root = handoverRoot();
  mountHandoverDossiers(root, { api, site: 'site-1', role: 'owner', t });
  await flush();
  await root.firstElementChild.onclick({ target: { closest: () => ({ dataset: { handoverAction: 'open', id: dossier.id } }) } });
  await flush();
  assert.match(root.innerHTML, /data-handover-form="attest"/);
  // Every attempt reads its own form object, so no dataset survives the re-render that follows the failure.
  const submit = () => root.firstElementChild.onsubmit({ preventDefault() {}, target: { closest: () => ({
    dataset: { handoverForm: 'attest' }, elements: {
      authority: { value: 'grant-1:' }, text: { value: 'Delivery attested.' },
      password: { value: 'Synthetic-test-password!' },
    },
  }) } });
  await submit();
  assert.equal(keys.length, 1);
  assert.match(root.innerHTML, /role="alert"/);
  assert.match(root.innerHTML, /data-handover-form="attest"/);
  await submit();
  assert.equal(keys.length, 2);
  assert.equal(keys[1], keys[0]);
  assert.doesNotMatch(root.innerHTML, /data-handover-form="attest"/);
});
