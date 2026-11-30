import test from 'node:test';
import assert from 'node:assert/strict';
import { messages } from '../app/i18n.mjs';
import { mountHandoverDossiers, renderHandoverDetail, renderHandoverState } from '../app/handover-ui.mjs';

const t = language => key => messages[language][key] || key;

const decision = {
  id: 'decision-1', site_id: 'site-1', dossier_id: 'dossier-1', revision_id: 'revision-1', revision_number: 1,
  revision_content_hash: 'a'.repeat(64), outcome: 'released_with_restrictions',
  conditions: 'Delivery allowed only with supervision.', measures: 'Daily punch-list check.',
  scope: [{ kind: 'place', id: 'place-1' }], users: [{ role: 'verifier' }],
  validity: { until: '2030-12-31' }, validity_timezone: 'Europe/Rome',
  residual_actions: [{ action: 'Close the punch list', responsibleUserId: 'user-owner' }],
  decided_by_id: 'user-owner', decided_at: '2030-02-01T11:00:00.000Z', created_at: '2030-02-01T11:00:00.000Z',
};

const released = {
  site_id: 'site-1', dossier_id: 'dossier-1', state: 'released_with_restrictions', decision,
  expiresAt: '2030-12-31T23:00:00.000Z', expired: false, basis: 'verified',
  revoked_at: null, suspended_until: null, events: [],
};
const suspension = {
  id: 'event-1', site_id: 'site-1', dossier_id: 'dossier-1', decision_id: decision.id, kind: 'suspension',
  reason: 'Synthetic safety hold.', suspended_until: '2030-02-01T12:00:00.000Z',
  actor_id: 'user-owner', created_at: '2030-02-01T11:30:00.000Z',
};
const revocation = {
  ...suspension, id: 'event-2', kind: 'revocation', suspended_until: null, reason: 'Synthetic withdrawal.',
  created_at: '2030-02-01T13:00:00.000Z',
};

const dossier = { id: 'dossier-1', title: 'Synthetic handover', current_revision_id: 'revision-1', revisions: [] };
const revision = {
  id: 'revision-1', dossier_id: 'dossier-1', revision: 1, status: 'published', title: 'Issued handover',
  intended_use: 'Delivery documentation', excluded_place_ids: [], content_hash: 'a'.repeat(64), hash_valid: true, refs: [],
};

// C-09: the panel states the state computed by the server, with the events that
// changed it, and never derives a release from a decision by itself.
for (const language of ['it', 'en']) {
  test(`handover effective state ${language} shows the computed state and its events`, () => {
    const html = renderHandoverState({ state: { ...released, events: [suspension] }, canWrite: false, t: t(language) });
    assert.match(html, /data-handover-state/);
    assert.match(html, /data-release-state="released_with_restrictions"/);
    assert.ok(html.includes(messages[language].releaseOutcomeRestricted));
    assert.ok(html.includes(messages[language].handoverEffectiveState));
    assert.ok(html.includes(messages[language].stateEvents));
    // The validity is shown with the zone frozen with the decision.
    assert.match(html, /2030-12-31\s+· Europe\/Rome/);
    assert.match(html, /data-state-event-id="event-1"/);
    assert.ok(html.includes(messages[language].stateEventSuspension));
    assert.match(html, /Synthetic safety hold\./);
    assert.match(html, /2030-02-01 12:00:00 UTC/);
    assert.doesNotMatch(html, /data-handover-form="release-suspend"/);
    assert.doesNotMatch(html, /data-handover-form="release-revoke"/);
  });
}

test('a state that cannot be verified says so instead of assuming a release', () => {
  for (const language of ['it', 'en']) {
    const html = renderHandoverState({ state: null, canWrite: true, t: t(language) });
    assert.match(html, /data-release-state="unverifiable"/);
    assert.ok(html.includes(messages[language].stateUnverifiable));
    assert.ok(html.includes(messages[language].stateUnverifiableHint));
    assert.doesNotMatch(html, /data-handover-form="release-(suspend|revoke)"/);
  }
  // No state was loaded yet: the panel is absent rather than optimistic.
  assert.equal(renderHandoverState({ state: undefined, t: t('en') }), '');
  // A server-side basis that drifted is surfaced with its reason.
  for (const [basis, key] of [['revision_not_current', 'stateBasisRevisionNotCurrent'],
    ['content_changed', 'stateBasisContentChanged'], ['revision_missing', 'stateBasisRevisionMissing'],
    ['validity_unreadable', 'stateBasisValidityUnreadable']]) {
    const drifted = renderHandoverState({ state: { ...released, state: 'unverifiable', basis }, t: t('en') });
    assert.match(drifted, new RegExp(`data-state-basis="${basis}"`));
    assert.ok(drifted.includes(messages.en[key]));
    assert.doesNotMatch(drifted, /data-handover-form="release-(suspend|revoke)"/);
  }
});

test('an expired, suspended or revoked state is explained, not silently released', () => {
  const expired = renderHandoverState({ state: { ...released, state: 'not_released', expired: true }, t: t('en') });
  assert.match(expired, /data-release-state="not_released"/);
  assert.match(expired, /data-state-expired="true"/);
  assert.match(expired, /2030-12-31 23:00:00 UTC/);
  const suspended = renderHandoverState({ state: { ...released, state: 'suspended', suspended_until: suspension.suspended_until },
    t: t('en') });
  assert.match(suspended, /data-release-state="suspended"/);
  assert.ok(suspended.includes(messages.en.stateSuspended));
  const indefinite = renderHandoverState({ state: { ...released, state: 'suspended', suspended_until: null,
    events: [{ ...suspension, suspended_until: null }] }, t: t('it') });
  assert.ok(indefinite.includes(messages.it.stateIndefinite));
  const revoked = renderHandoverState({ state: { ...released, state: 'revoked', revoked_at: revocation.created_at,
    events: [revocation] }, t: t('it') });
  assert.match(revoked, /data-release-state="revoked"/);
  assert.ok(revoked.includes(messages.it.stateRevoked));
  assert.ok(revoked.includes(messages.it.stateFinal));
});

test('suspension and revocation forms appear only for a writer and a live release', () => {
  const writable = renderHandoverState({ state: released, canWrite: true, t: t('en') });
  assert.match(writable, /data-handover-form="release-suspend"/);
  assert.match(writable, /data-handover-form="release-revoke"/);
  assert.match(writable, /type="datetime-local"/);
  assert.match(writable, /name="password"/);
  assert.ok(writable.includes(messages.en.stateSuspendHint));
  assert.ok(writable.includes(messages.en.stateRevokeHint));
  // A revoked release cannot be revoked again or suspended.
  const revoked = renderHandoverState({ state: { ...released, state: 'revoked', events: [revocation] },
    canWrite: true, t: t('en') });
  assert.doesNotMatch(revoked, /data-handover-form="release-(suspend|revoke)"/);
  // A decision that releases nothing offers no action.
  const notReleased = renderHandoverState({ state: { ...released, state: 'not_released',
    decision: { ...decision, outcome: 'not_released' } }, canWrite: true, t: t('en') });
  assert.doesNotMatch(notReleased, /data-handover-form="release-(suspend|revoke)"/);
  // No decision at all: the state is stated, with nothing to act on.
  const undecided = renderHandoverState({ state: { ...released, state: 'not_released', decision: null, expiresAt: null,
    events: [] }, canWrite: true, t: t('en') });
  assert.ok(undecided.includes(messages.en.releaseNone));
  assert.doesNotMatch(undecided, /data-handover-form="release-(suspend|revoke)"/);
});

test('the dossier detail renders the effective state above the release history', () => {
  const html = renderHandoverDetail({ dossier, selectedRevision: revision, canWrite: false,
    releases: { decisions: [decision] }, releaseState: released, t: t('en') });
  assert.match(html, /data-handover-state/);
  assert.ok(html.indexOf('data-handover-state') < html.indexOf('data-handover-releases'));
  assert.doesNotMatch(renderHandoverDetail({ dossier, selectedRevision: revision, canWrite: false, t: t('en') }),
    /data-handover-state/);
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

// The mounted dossier asks the server for the state and submits what the form
// says; it never derives the state from the decision history it already holds.
test('mounting the dossier shows the server state and records a suspension and a revocation', async () => {
  const t = key => messages.it[key] || key;
  const recorded = [], reauthentications = [];
  let current = released;
  const api = {
    listHandoverDossiers: async () => [{ id: dossier.id, title: dossier.title, revision_count: 1,
      current_revision: { id: revision.id, revision: 1, status: 'published', title: revision.title,
        content_hash: revision.content_hash } }],
    getHandoverDossier: async () => dossier,
    getHandoverRevision: async () => revision,
    getHandoverAttestations: async () => null,
    listHandoverReleases: async () => ({ decisions: [decision] }),
    getHandoverReleaseState: async () => current,
    recordHandoverReleaseState: async (site, dossierId, body) => {
      recorded.push({ site, dossierId, body });
      current = body.kind === 'revocation'
        ? { ...released, state: 'revoked', revoked_at: revocation.created_at, events: [revocation] }
        : { ...released, state: 'suspended', suspended_until: body.suspendedUntil, events: [suspension] };
      return current;
    },
    reauthenticate: async input => { reauthentications.push(input); return {}; },
    listPlaces: async () => [], listAssets: async () => [], listAttachments: async () => [],
  };
  const root = handoverRoot();
  mountHandoverDossiers(root, { api, site: 'site-1', role: 'owner', t });
  await flush();
  await root.firstElementChild.onclick({ target: { closest: () => ({ dataset: { handoverAction: 'open', id: dossier.id } }) } });
  await flush();
  assert.match(root.innerHTML, /data-release-state="released_with_restrictions"/);

  const submit = form => root.firstElementChild.onsubmit({ preventDefault() {}, target: { closest: () => form } });
  await submit({ dataset: { handoverForm: 'release-suspend' }, elements: {
    reason: { value: 'Synthetic safety hold.' }, suspendedUntil: { value: '2030-02-01T12:00' },
  } });
  await flush();
  assert.equal(recorded.length, 1);
  assert.equal(recorded[0].site, 'site-1');
  assert.equal(recorded[0].dossierId, dossier.id);
  assert.deepEqual(recorded[0].body, { kind: 'suspension', decisionId: decision.id,
    reason: 'Synthetic safety hold.', suspendedUntil: new Date('2030-02-01T12:00').toISOString() });
  assert.match(root.innerHTML, /data-release-state="suspended"/);

  await submit({ dataset: { handoverForm: 'release-revoke' }, elements: {
    reason: { value: 'Synthetic withdrawal.' }, password: { value: 'Synthetic-test-password!' },
  } });
  await flush();
  assert.deepEqual(reauthentications, [{ password: 'Synthetic-test-password!' }]);
  assert.equal(recorded.length, 2);
  assert.deepEqual(recorded[1].body, { kind: 'revocation', decisionId: decision.id, reason: 'Synthetic withdrawal.' });
  assert.match(root.innerHTML, /data-release-state="revoked"/);
  assert.doesNotMatch(root.innerHTML, /data-handover-form="release-(suspend|revoke)"/);
});

test('a failed state read renders the unverifiable notice instead of a release', async () => {
  const t = key => messages.it[key] || key;
  const api = {
    listHandoverDossiers: async () => [{ id: dossier.id, title: dossier.title, revision_count: 1, current_revision: null }],
    getHandoverDossier: async () => dossier,
    getHandoverRevision: async () => revision,
    getHandoverAttestations: async () => null,
    listHandoverReleases: async () => ({ decisions: [decision] }),
    getHandoverReleaseState: async () => { throw new Error('apiUnavailable'); },
    listPlaces: async () => [], listAssets: async () => [], listAttachments: async () => [],
  };
  const root = handoverRoot();
  mountHandoverDossiers(root, { api, site: 'site-1', role: 'viewer', t });
  await flush();
  await root.firstElementChild.onclick({ target: { closest: () => ({ dataset: { handoverAction: 'open', id: dossier.id } }) } });
  await flush();
  assert.match(root.innerHTML, /data-release-state="unverifiable"/);
  assert.ok(root.innerHTML.includes(messages.it.stateUnverifiableHint));
  assert.doesNotMatch(root.innerHTML, /data-handover-form="release-(suspend|revoke)"/);
});
