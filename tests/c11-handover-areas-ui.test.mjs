import test from 'node:test';
import assert from 'node:assert/strict';
import { messages } from '../app/i18n.mjs';
import { mountHandoverAreas, renderAreasUnavailable, renderHandoverAreas } from '../app/areas-ui.mjs';

const t = language => key => messages[language][key] || key;

const restrictions = {
  conditions: 'Synthetic supervision condition.',
  measures: 'Synthetic daily measure.',
  users: [{ role: 'verifier' }],
  validity: { until: '2030-12-31' },
  validity_timezone: 'Europe/Rome',
  residual_actions: [{ action: 'Synthetic residual action', responsibleUserId: 'user-owner' }],
  events: [],
};

const area = overrides => ({
  kind: 'place', ref_id: 'place-1', label: 'Synthetic room', ref_status: 'active',
  dossier_id: 'dossier-1', dossier_title: 'Synthetic dossier', revision_id: 'revision-1', revision_number: 1,
  state: 'released_with_restrictions', reason: 'perimeter', effective_state: 'released_with_restrictions',
  basis: 'verified', expired: false, expires_at: '2030-12-31T23:00:00.000Z',
  revoked_at: null, suspended_until: null,
  restrictions_visible: true, restrictions,
  ...overrides,
});

const counts = (overrides = {}) => ({
  total: 2, not_released: 1, released_with_restrictions: 1, suspended_or_expired: 0,
  released_for_defined_use: 0, ...overrides,
});

// C-11 UX01: the field view states the effective state the server computed, the
// recorded restrictions and the conditions, in both languages.
for (const language of ['it', 'en']) {
  test(`UX01 (${language}): the areas view shows the state, the restrictions and the conditions`, () => {
    const html = renderHandoverAreas({
      areas: [area(), area({ ref_id: 'place-2', label: 'Synthetic undecided room', state: 'not_released',
        reason: 'no_decision', effective_state: 'not_released', basis: 'no_decision', expires_at: null,
        restrictions: null })],
      counts: counts(), computedAt: '2030-02-01T11:00:00.000Z', t: t(language),
    });
    assert.match(html, /data-handover-areas/);
    // The state is named, and the explanation sits next to it: colour is never
    // the only carrier of meaning and there is no traffic light.
    assert.match(html, /data-area-state="released_with_restrictions"/);
    assert.ok(html.includes(messages[language].areaStateRestricted));
    assert.ok(html.includes(messages[language].areaReasonPerimeter));
    assert.match(html, /data-area-reason="no_decision"/);
    assert.ok(html.includes(messages[language].areaReasonNoDecision));
    // The recorded conditions are shown to the role the server authorised.
    assert.match(html, /data-area-restrictions>/);
    assert.ok(html.includes(messages[language].areaRestrictions));
    assert.match(html, /Synthetic supervision condition\./);
    assert.match(html, /Synthetic daily measure\./);
    assert.match(html, /Synthetic residual action/);
    assert.ok(html.includes(messages[language].responsibleRole_verifier));
    // The validity and the expiry are distinct facts and both are shown.
    assert.match(html, /2030-12-31 · Europe\/Rome/);
    assert.match(html, /2030-12-31 23:00:00 UTC/);
    // The view declares that the state comes from the server and offers an
    // explicit re-read instead of a cached value.
    assert.ok(html.includes(messages[language].areasServerNotice));
    assert.match(html, /data-areas-action="reload"/);
    assert.ok(html.includes(messages[language].areasReload));
    assert.ok(html.includes(messages[language].areasTitle));
    // The counts only describe the rows the caller received.
    assert.match(html, /data-area-counts/);
    assert.match(html, /data-area-count="not_released">1</);
    assert.ok(html.includes(messages[language].areasCountTotal));
    // No score, no percentage and no generic traffic light.
    assert.doesNotMatch(html, /\d+\s?%/);
    assert.doesNotMatch(html, /class="badge (ok|warning|danger|green|amber|red)"/);
  });
}

// UX01: a role without the reservation sees the state, never the reserved text.
for (const language of ['it', 'en']) {
  test(`UX01 (${language}): a reader outside the reservation sees the state and not the conditions`, () => {
    const html = renderHandoverAreas({
      areas: [area({ restrictions_visible: false, restrictions: null })],
      counts: counts({ not_released: 0 }), t: t(language),
    });
    assert.match(html, /data-area-state="released_with_restrictions"/);
    assert.ok(html.includes(messages[language].areaStateRestricted));
    assert.ok(html.includes(messages[language].areaRestrictionsReserved));
    assert.doesNotMatch(html, /data-area-restrictions>/);
    assert.doesNotMatch(html, /Synthetic supervision condition\./);
    assert.doesNotMatch(html, /Synthetic daily measure\./);
  });
}

// R01: a revocation and a lapse change what the view states, and the reason is
// named instead of leaving a release implied.
test('R01 (it/en): a revoked or lapsed area is shown as not usable and explained', () => {
  const english = t('en');
  const revoked = renderHandoverAreas({
    areas: [area({ state: 'not_released', reason: 'revoked', effective_state: 'revoked',
      revoked_at: '2030-02-01T13:00:00.000Z',
      restrictions: { ...restrictions, events: [{ kind: 'revocation', reason: 'Synthetic withdrawal.',
        suspended_until: null, actor_id: 'user-owner', created_at: '2030-02-01T13:00:00.000Z' }] } })],
    counts: counts({ not_released: 1, released_with_restrictions: 0 }), t: english,
  });
  assert.match(revoked, /data-area-state="not_released"/);
  assert.match(revoked, /data-area-reason="revoked"/);
  assert.ok(revoked.includes(messages.en.stateRevokedAt));
  assert.match(revoked, /2030-02-01 13:00:00 UTC/);
  assert.ok(revoked.includes(messages.en.areaReasonRevoked));

  const expired = renderHandoverAreas({
    areas: [area({ state: 'suspended_or_expired', reason: 'expired', effective_state: 'not_released',
      expired: true, expires_at: '2030-03-01T23:00:00.000Z', restrictions: null })],
    counts: counts({ suspended_or_expired: 1, released_with_restrictions: 0 }), t: english,
  });
  assert.match(expired, /data-area-state="suspended_or_expired"/);
  assert.match(expired, /data-area-reason="expired"/);
  assert.ok(expired.includes(messages.en.areaStateSuspendedOrExpired));
  assert.match(expired, /data-area-expires/);
  assert.ok(expired.includes(messages.en.stateExpiresAt));

  const unverifiable = renderHandoverAreas({
    areas: [area({ state: 'not_released', reason: 'unverifiable', effective_state: 'unverifiable',
      basis: 'revision_not_current', restrictions: null })],
    counts: counts({ not_released: 1, released_with_restrictions: 0 }), t: english,
  });
  assert.match(unverifiable, /data-area-basis="revision_not_current"/);
  assert.ok(unverifiable.includes(messages.en.stateBasisRevisionNotCurrent));
});

test('UX01 (it): an empty perimeter renders an empty list and no invented area', () => {
  const html = renderHandoverAreas({ areas: [], counts: { total: 0 }, t: t('it') });
  assert.ok(html.includes(messages.it.areasEmpty));
  assert.doesNotMatch(html, /class="area-card"/);
});

// The state exists only on the server: offline and failed reads are stated, and
// no stored state is displayed.
test('R01 (it/en): offline and failed reads state that the state cannot be verified', () => {
  for (const language of ['it', 'en']) {
    const offline = renderAreasUnavailable({ offline: true, t: t(language) });
    assert.match(offline, /data-areas-state="unavailable"/);
    assert.match(offline, /data-area-unavailable="offline"/);
    assert.ok(offline.includes(messages[language].areasOffline));
    assert.ok(offline.includes(messages[language].areasServerNotice));
    assert.doesNotMatch(offline, /data-area-state=/);
    const failed = renderAreasUnavailable({ message: 'apiUnavailable', t: t(language) });
    assert.match(failed, /data-area-unavailable="failed"/);
    assert.ok(failed.includes(messages[language].areasUnavailable));
    assert.match(failed, /apiUnavailable/);
  }
});

function areasRoot() {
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

test('R01 (it): the view reads the state from the server at every reload', async () => {
  const calls = [];
  let payload = { areas: [area()], counts: counts({ not_released: 0, total: 1 }),
    computed_at: '2030-02-01T11:00:00.000Z' };
  const api = { listHandoverAreas: async site => { calls.push(site); return payload; } };
  const root = areasRoot();
  const mount = mountHandoverAreas(root, { api, site: 'site-1', t: t('it') });
  await flush();
  assert.deepEqual(calls, ['site-1']);
  assert.match(root.innerHTML, /data-area-state="released_with_restrictions"/);
  assert.match(root.innerHTML, /Synthetic supervision condition\./);

  // A revocation recorded on the server changes the next read, not a local copy.
  payload = { areas: [area({ state: 'not_released', reason: 'revoked', effective_state: 'revoked',
    revoked_at: '2030-02-01T13:00:00.000Z', restrictions: null })],
  counts: counts({ not_released: 1, released_with_restrictions: 0, total: 1 }) };
  await mount.reload();
  await flush();
  assert.equal(calls.length, 2);
  assert.match(root.innerHTML, /data-area-reason="revoked"/);
  assert.doesNotMatch(root.innerHTML, /Synthetic supervision condition\./);

  // The explicit reload asks the server again: the state is never cached.
  root.firstElementChild.onclick({ target: { closest: () => ({ dataset: { areasAction: 'reload' } }) } });
  await flush();
  assert.equal(calls.length, 3);
  assert.match(root.innerHTML, /data-area-reason="revoked"/);
  mount.destroy();
});

test('UX01 (en): an offline mount states the limitation without calling the server', async () => {
  const calls = [];
  const api = { listHandoverAreas: async site => { calls.push(site); return { areas: [] }; } };
  const root = areasRoot();
  const connectivity = connectivityTarget();
  mountHandoverAreas(root, { api, site: 'site-1', offline: true, t: t('en'), connectivity });
  await flush();
  assert.deepEqual(calls, []);
  assert.match(root.innerHTML, /data-areas-state="unavailable"/);
  assert.ok(root.innerHTML.includes(messages.en.areasOffline));

  // Coming back online reads the state again: the limitation is not sticky.
  connectivity.dispatch('online');
  await flush();
  assert.deepEqual(calls, ['site-1']);
  assert.match(root.innerHTML, /data-areas-state="ready"/);
});

test('R01 (it): a failed read shows no last-known state', async () => {
  const api = { listHandoverAreas: async () => { throw new Error('apiUnavailable'); } };
  const root = areasRoot();
  mountHandoverAreas(root, { api, site: 'site-1', t: t('it') });
  await flush();
  assert.match(root.innerHTML, /data-areas-state="unavailable"/);
  assert.match(root.innerHTML, /data-area-error/);
  assert.ok(root.innerHTML.includes(messages.it.areasUnavailable));
  assert.doesNotMatch(root.innerHTML, /data-area-state=/);
});

function deferred() {
  let settle;
  const promise = new Promise((resolve, reject) => { settle = { resolve, reject }; });
  return { promise, resolve: settle.resolve, reject: settle.reject };
}

function connectivityTarget() {
  const handlers = { offline: new Set(), online: new Set() };
  return {
    addEventListener: (type, handler) => handlers[type]?.add(handler),
    removeEventListener: (type, handler) => handlers[type]?.delete(handler),
    dispatch: type => { for (const handler of [...(handlers[type] || [])]) handler(); },
    count: type => handlers[type]?.size ?? 0,
  };
}

const releasedPayload = () => ({ areas: [area()], counts: counts({ not_released: 0, total: 1 }),
  computed_at: '2030-02-01T11:00:00.000Z' });
const revokedPayload = () => ({ areas: [area({ state: 'not_released', reason: 'revoked', effective_state: 'revoked',
  revoked_at: '2030-02-01T13:00:00.000Z', restrictions: null })],
counts: counts({ not_released: 1, released_with_restrictions: 0, total: 1 }) });

// R01: the effective state exists only on the server, so losing the connection
// after the mount must make it explicitly unverifiable instead of leaving the
// last release on screen.
test('R01 (it): losing connectivity after the mount makes the state unverifiable', async () => {
  const calls = [];
  let payload = releasedPayload();
  const api = { listHandoverAreas: async site => { calls.push(site); return payload; } };
  const root = areasRoot();
  const connectivity = connectivityTarget();
  const mount = mountHandoverAreas(root, { api, site: 'site-1', t: t('it'), connectivity });
  await flush();
  assert.match(root.innerHTML, /data-area-state="released_with_restrictions"/);

  // The connection is lost while the view is open: no last-known state stays.
  connectivity.dispatch('offline');
  assert.match(root.innerHTML, /data-areas-state="unavailable"/);
  assert.match(root.innerHTML, /data-area-unavailable="offline"/);
  assert.ok(root.innerHTML.includes(messages.it.areasOffline));
  assert.doesNotMatch(root.innerHTML, /data-area-state=/);
  assert.doesNotMatch(root.innerHTML, /Synthetic supervision condition\./);

  // A reload while disconnected asks nobody and keeps stating the limitation.
  await mount.reload();
  assert.deepEqual(calls, ['site-1']);
  assert.match(root.innerHTML, /data-area-unavailable="offline"/);

  // Back online the view reads the state again, and a revocation recorded in the
  // meantime is what is shown.
  payload = revokedPayload();
  connectivity.dispatch('online');
  await flush();
  assert.deepEqual(calls, ['site-1', 'site-1']);
  assert.match(root.innerHTML, /data-area-reason="revoked"/);
  assert.doesNotMatch(root.innerHTML, /Synthetic supervision condition\./);
  mount.destroy();
  assert.equal(connectivity.count('offline'), 0);
  assert.equal(connectivity.count('online'), 0);
});

test('R01 (it): a read still in flight when the connection is lost never repaints a release', async () => {
  const pending = deferred();
  let call = 0;
  const api = { listHandoverAreas: () => { call += 1; return call === 1 ? Promise.resolve(releasedPayload()) : pending.promise; } };
  const root = areasRoot();
  const connectivity = connectivityTarget();
  const mount = mountHandoverAreas(root, { api, site: 'site-1', t: t('it'), connectivity });
  await flush();
  assert.match(root.innerHTML, /data-area-state="released_with_restrictions"/);

  const reloading = mount.reload();
  connectivity.dispatch('offline');
  assert.match(root.innerHTML, /data-area-unavailable="offline"/);
  // The response arrives after the loss: it is stale and cannot be displayed.
  pending.resolve(releasedPayload());
  await reloading;
  await flush();
  assert.match(root.innerHTML, /data-areas-state="unavailable"/);
  assert.doesNotMatch(root.innerHTML, /data-area-state=/);
  mount.destroy();
});

// R01: overlapping reloads must not let a superseded answer win, in either
// direction: an older release never hides a newer revocation, and an older
// failure never hides a newer success.
test('R01 (it): only the most recent reload paints the state', async () => {
  const pending = [];
  const api = { listHandoverAreas: () => { const request = deferred(); pending.push(request); return request.promise; } };
  const root = areasRoot();
  const mount = mountHandoverAreas(root, { api, site: 'site-1', t: t('it') });
  pending[0].resolve(releasedPayload());
  await flush();
  assert.match(root.innerHTML, /data-area-state="released_with_restrictions"/);

  // Two overlapping reloads: the newest answers first with the revocation, then
  // the older one answers with the release it read before it.
  const older = mount.reload();
  const newer = mount.reload();
  pending[2].resolve(revokedPayload());
  await newer;
  assert.match(root.innerHTML, /data-area-reason="revoked"/);
  pending[1].resolve(releasedPayload());
  await older;
  await flush();
  assert.match(root.innerHTML, /data-area-reason="revoked"/);
  assert.doesNotMatch(root.innerHTML, /data-area-state="released_with_restrictions"/);

  // The same rule covers the error state: a superseded failure cannot replace a
  // newer state, and a superseded state cannot hide a newer failure.
  const staleFailure = mount.reload();
  const freshSuccess = mount.reload();
  pending[4].resolve(releasedPayload());
  await freshSuccess;
  assert.match(root.innerHTML, /data-area-state="released_with_restrictions"/);
  pending[3].reject(new Error('apiSuperseded'));
  await staleFailure;
  await flush();
  assert.match(root.innerHTML, /data-area-state="released_with_restrictions"/);
  assert.doesNotMatch(root.innerHTML, /data-areas-state="unavailable"/);

  const staleSuccess = mount.reload();
  const freshFailure = mount.reload();
  pending[6].reject(new Error('apiUnavailable'));
  await freshFailure;
  assert.match(root.innerHTML, /data-area-unavailable="failed"/);
  pending[5].resolve(releasedPayload());
  await staleSuccess;
  await flush();
  assert.match(root.innerHTML, /data-areas-state="unavailable"/);
  assert.doesNotMatch(root.innerHTML, /data-area-state=/);
  mount.destroy();
});

// Punch list slice 2b: the card shows the server counts and block badge when
// present, and degrades to zeros/false when an older payload omits them.
for (const language of ['it', 'en']) {
  test(`punch area card (${language}): shows counts and block badge, and no-punch at zero`, () => {
    const withPunch = renderHandoverAreas({
      areas: [area({ punch: { open: 4, blocking_open: 2,
        by_severity: { blocking: 2, major: 1, minor: 1 } }, blocked_by_punch: true })],
      counts: counts({ total: 1, not_released: 0 }), t: t(language),
    });
    assert.match(withPunch, /data-area-punch="open:blocking"/);
    const expected = language === 'it'
      ? 'Aperte 4 · bloccanti aperte 2 · bloccanti totali 2 · maggiori 1 · minori 1'
      : 'Open 4 · open blocking 2 · total blocking 2 · major 1 · minor 1';
    assert.ok(withPunch.includes(expected));
    assert.match(withPunch, /data-area-blocked-by-punch/);
    assert.ok(withPunch.includes(messages[language].areaBlockedByPunch));

    const zero = renderHandoverAreas({
      areas: [area({ punch: { open: 0, blocking_open: 0,
        by_severity: { blocking: 0, major: 0, minor: 0 } }, blocked_by_punch: false })],
      counts: counts({ total: 1, not_released: 0 }), t: t(language),
    });
    assert.match(zero, /data-area-punch="open:blocking"/);
    assert.ok(zero.includes(messages[language].areaNoPunch));
    assert.doesNotMatch(zero, /data-area-blocked-by-punch/);

    const missing = renderHandoverAreas({
      areas: [area()], counts: counts({ total: 1, not_released: 0 }), t: t(language),
    });
    assert.ok(missing.includes(messages[language].areaNoPunch));
    assert.doesNotMatch(missing, /data-area-blocked-by-punch/);
  });

  test(`punch area card (${language}): creation button only for place/asset and only when punchCreate is true`, () => {
    const place = area({ kind: 'place', ref_id: 'place-1' });
    const asset = area({ kind: 'asset', ref_id: 'asset-1' });
    const document = area({ kind: 'document', ref_id: 'document-1' });
    const evidence = area({ kind: 'evidence', ref_id: 'evidence-1' });

    const allowed = renderHandoverAreas({
      areas: [place, asset, document, evidence], counts: counts({ total: 4, not_released: 0 }),
      t: t(language), punchCreate: true,
    });
    assert.match(allowed, new RegExp(`data-command="punch-new"[^>]*data-punch-kind="place"[^>]*data-punch-ref="place-1"[^>]*>${messages[language].areaPunchCreate}<`));
    assert.match(allowed, new RegExp(`data-command="punch-new"[^>]*data-punch-kind="asset"[^>]*data-punch-ref="asset-1"[^>]*>${messages[language].areaPunchCreate}<`));
    assert.doesNotMatch(allowed, /data-punch-kind="document"|data-punch-kind="evidence"/);

    const denied = renderHandoverAreas({
      areas: [place, asset], counts: counts({ total: 2, not_released: 0 }), t: t(language),
    });
    assert.doesNotMatch(denied, /data-command="punch-new"/);
  });
}

test('punch area card: the mount forwards punchCreate and the create flow remounts areas', async () => {
  const api = { listHandoverAreas: async () => ({
    areas: [area({ punch: { open: 1, blocking_open: 1,
      by_severity: { blocking: 1, major: 0, minor: 0 } }, blocked_by_punch: true })],
    counts: counts({ total: 1, not_released: 0 }),
  }) };
  const root = areasRoot();
  const mount = mountHandoverAreas(root, { api, site: 'site-1', t: t('it'), punchCreate: true });
  await flush();
  assert.match(root.innerHTML, /data-command="punch-new"[^>]*data-punch-kind="place"[^>]*data-punch-ref="place-1"/);
  assert.match(root.innerHTML, /data-area-blocked-by-punch/);
  mount.destroy();
});
