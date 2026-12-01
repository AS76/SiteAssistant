import test from 'node:test';
import assert from 'node:assert/strict';
import { createApi } from '../app/api.mjs';
import { messages } from '../app/i18n.mjs';
import { renderHandoverDetail } from '../app/handover-ui.mjs';
import { mountHandoverDossiers } from '../app/handover-ui.mjs';
import {
  captureDetailInput, readDetailServerValues, restoreDetailInput,
} from '../app/handover-ui.mjs';
import {
  EXECUTION_REQUIREMENTS, executionOutcomeFromAccess, executionOutcomeFromError, executionOutcomeKey,
  executionRequirementsFor, renderHandoverExecutionLinks,
} from '../app/execution-links-ui.mjs';

const t = language => key => messages[language][key] || key;

const revision = {
  id: 'revision-1', dossier_id: 'dossier-1', revision: 1, status: 'published', title: 'Synthetic handover',
  intended_use: 'Delivery documentation', excluded_place_ids: [], content_hash: 'a'.repeat(64), hash_valid: true,
  refs: [
    { id: 'ref-1', ref_kind: 'place', ref_id: 'place-1', label: 'Synthetic pump room', ref_status: 'active' },
  ],
};
const dossier = {
  id: 'dossier-1', title: 'Synthetic handover', current_revision_id: revision.id, revisions: [revision],
};

const link = overrides => ({
  id: 'link-1', site_id: 'site-1', dossier_id: 'dossier-1', revision_id: revision.id,
  scope: { kind: 'place', ref_id: 'place-1', label: 'Synthetic pump room', status: 'active' },
  target: { kind: 'task', id: 'task-1', label: 'Synthetic task', status: 'todo' },
  requirement: 'start', created_by_id: 'user-owner', created_at: '2030-02-01T09:00:00.000Z',
  revoked_at: null, revoked_by_id: null, revoke_reason: null, active: true,
  ...overrides,
});
const revokedLink = link({
  id: 'link-2', target: { kind: 'wbs', id: 'wbs-1', label: '1.2 · Synthetic package', status: 'active' },
  requirement: 'access', active: false, revoked_at: '2030-02-02T10:00:00.000Z',
  revoked_by_id: 'user-owner', revoke_reason: 'Synthetic withdrawal.',
});

const targets = {
  wbs: [{ id: 'wbs-1', label: '1.2 · Synthetic package' }],
  task: [{ id: 'task-1', label: 'Synthetic task · todo' }],
  deviation: [{ id: 'deviation-1', label: 'D-1 · Synthetic deviation' }],
};
const allowed = { outcome: 'allowed', coverage: 'perimeter', state: 'released_with_restrictions' };

// C-13 UX01: the list names the target, its recorded status, the link state and
// the outcome the server computed, in both languages.
for (const language of ['it', 'en']) {
  test(`C-13 UX01 (${language}): the link list shows target, scope, link state and outcome`, () => {
    const html = renderHandoverExecutionLinks({
      links: [link({ id: 'link-9', target: { kind: 'deviation', id: 'deviation-1',
        label: 'D-1 · Synthetic deviation', status: 'open' } })],
      outcomes: { [executionOutcomeKey('deviation', 'deviation-1', 'start')]: allowed },
      targets, targetStates: { wbs: 'ready', task: 'ready', deviation: 'ready' },
      currentRevision: revision, canWrite: true, t: t(language),
    });
    assert.match(html, /data-handover-execution-links/);
    // The target is shown as recorded, with the kind and its own status.
    assert.match(html, /data-target-kind="deviation"/);
    assert.ok(html.includes(messages[language].executionTargetDeviation));
    assert.match(html, /D-1 · Synthetic deviation/);
    assert.match(html, /<td>open<\/td>/);
    // The area of the revision and the declared requirement are named.
    assert.ok(html.includes(messages[language].handoverRefPlace));
    assert.match(html, /Synthetic pump room/);
    assert.ok(html.includes(messages[language].executionRequirementStart));
    // The outcome is the server's answer, with the coverage and the state.
    assert.match(html, /data-execution-outcome="allowed"/);
    assert.ok(html.includes(messages[language].executionLinkOutcomeAllowed));
    assert.match(html, /data-execution-coverage="perimeter"/);
    assert.ok(html.includes(messages[language].executionLinkCoveredPerimeter));
    assert.ok(html.includes(messages[language].releaseOutcomeRestricted));
    // The link state is separate from the outcome of the prerequisite.
    assert.ok(html.includes(messages[language].executionLinkActive));
    assert.ok(html.includes(messages[language].executionLinksActive));
    // The declaration is shown with its instant and author.
    assert.match(html, /2030-02-01 09:00:00 UTC/);
    assert.match(html, /user-owner/);
    // No score, no percentage, no traffic light.
    assert.doesNotMatch(html, /\d+\s?%/);
    assert.doesNotMatch(html, /class="badge (ok|warning|danger|green|amber|red)"/);
    // The panel states where the outcome comes from.
    assert.ok(html.includes(messages[language].executionLinksServerNotice));
  });
}

test('C-13 UX01 (it): a revoked link stays in the history with author and reason', () => {
  const html = renderHandoverExecutionLinks({
    links: [link(), revokedLink], outcomes: { [executionOutcomeKey('task', 'task-1', 'start')]: allowed },
    targets, targetStates: { wbs: 'ready', task: 'ready', deviation: 'ready' },
    currentRevision: revision, canWrite: false, t: t('it'),
  });
  assert.match(html, /data-link-active="false"/);
  assert.match(html, /data-execution-outcome="inactive"/);
  assert.ok(html.includes(messages.it.executionLinkInactiveOutcome));
  assert.match(html, /data-execution-revoke-reason>Synthetic withdrawal\./);
  assert.ok(html.includes(messages.it.executionLinkRevokedAt));
  assert.match(html, /2030-02-02 10:00:00 UTC/);
  // A reader is told why it may not declare or revoke anything.
  assert.ok(html.includes(messages.it.executionLinksReadOnly));
  assert.doesNotMatch(html, /data-handover-form="execution-link"/);
  assert.doesNotMatch(html, /data-handover-form="revoke-execution-link"/);
});

test('C-13 UX01 (it/en): a prerequisite outside the perimeter or lost by the revision is stated', () => {
  for (const language of ['it', 'en']) {
    const outside = renderHandoverExecutionLinks({
      links: [link()],
      outcomes: { [executionOutcomeKey('task', 'task-1', 'start')]: { outcome: 'refused', reason: 'outside_perimeter' } },
      currentRevision: revision, t: t(language),
    });
    assert.match(outside, /data-execution-outcome="refused"/);
    assert.match(outside, /data-execution-refusal="outside_perimeter"/);
    assert.ok(outside.includes(messages[language].executionLinkOutsidePerimeter));
    assert.ok(outside.includes(messages[language].executionLinkOutcomeRefused));

    const dropped = renderHandoverExecutionLinks({
      links: [link()],
      outcomes: { [executionOutcomeKey('task', 'task-1', 'start')]: { outcome: 'refused', reason: 'revision_without_area' } },
      currentRevision: revision, t: t(language),
    });
    assert.match(dropped, /data-execution-refusal="revision_without_area"/);
    assert.ok(dropped.includes(messages[language].executionLinkRevisionWithoutArea));

    const unreleased = renderHandoverExecutionLinks({
      links: [link()],
      outcomes: { [executionOutcomeKey('task', 'task-1', 'start')]: { outcome: 'refused', reason: 'not_met' } },
      currentRevision: revision, t: t(language),
    });
    assert.match(unreleased, /data-execution-refusal="not_met"/);
    assert.ok(unreleased.includes(messages[language].executionLinkNotMet));
  }
});

// R01: the empty state names the dossier and invents no row.
test('C-13 R01 (it/en): an empty list shows the empty state', () => {
  for (const language of ['it', 'en']) {
    const html = renderHandoverExecutionLinks({ links: [], outcomes: {}, currentRevision: revision, t: t(language) });
    assert.match(html, /data-execution-links-empty/);
    assert.ok(html.includes(messages[language].executionLinksEmpty));
    assert.doesNotMatch(html, /data-execution-link-id=/);
    assert.match(html, /data-execution-links-counts/);
  }
});

// R01: a module the server denies is named, and no target of that kind is offered.
test('C-13 R01 (it/en): a denied target module is stated and its targets are not offered', () => {
  for (const language of ['it', 'en']) {
    const html = renderHandoverExecutionLinks({
      links: [], targets: { wbs: targets.wbs, task: [], deviation: targets.deviation },
      targetStates: { wbs: 'ready', task: 'denied', deviation: 'ready' },
      currentRevision: revision, canWrite: true, t: t(language),
    });
    assert.match(html, /data-execution-target-kind-denied="task"/);
    assert.ok(html.includes(messages[language].executionLinksModuleDenied));
    assert.ok(html.includes(messages[language].executionTargetTask));
    assert.doesNotMatch(html, /Synthetic task · todo/);
    // The other modules keep working: the denial is not global.
    assert.match(html, /1\.2 · Synthetic package/);
    assert.match(html, /data-handover-form="execution-link"/);
  }
});

test('C-13 UX01 (it): a listing failure is shown and no stored link is displayed', () => {
  const html = renderHandoverExecutionLinks({
    links: [], outcomes: {}, currentRevision: revision, error: messages.it.moduleUnavailable, t: t('it'),
  });
  assert.match(html, /role="alert" data-execution-links-error/);
  assert.ok(html.includes(messages.it.moduleUnavailable));
  assert.match(html, /data-execution-links-empty/);
});

test('C-13 UX01 (it): a link on a dossier without a published current revision cannot be declared', () => {
  const html = renderHandoverExecutionLinks({
    links: [], targets, targetStates: { wbs: 'ready', task: 'ready', deviation: 'ready' },
    currentRevision: null, canWrite: true, t: t('it'),
  });
  assert.match(html, /data-execution-links-no-revision/);
  assert.ok(html.includes(messages.it.executionLinksNoPublishedRevision));
  assert.doesNotMatch(html, /data-handover-form="execution-link"/);
});

// The form never claims there is nothing to choose before the server answered.
test('C-13 UX01 (it): while the targets are being read the form declares nothing yet', () => {
  const pending = renderHandoverExecutionLinks({ links: [], currentRevision: revision, canWrite: true, t: t('it') });
  assert.match(pending, /data-execution-links-targets-loading/);
  assert.ok(pending.includes(messages.it.executionLinksTargetsLoading));
  assert.doesNotMatch(pending, /data-handover-form="execution-link"/);

  const refused = renderHandoverExecutionLinks({
    links: [], currentRevision: revision, targets: {},
    targetStates: { wbs: 'denied', task: 'denied', deviation: 'unavailable' }, canWrite: true, t: t('it'),
  });
  assert.match(refused, /data-execution-links-no-target/);
  assert.ok(refused.includes(messages.it.executionLinksNoTarget));
  assert.doesNotMatch(refused, /data-handover-form="execution-link"/);
});

// The outcome is never interpreted: the server's refusal code and reason are
// mapped to the two coverage sentences the execution guard already reports.
test('C-13 R01: refusals and unreadable targets are mapped to the server answer', () => {
  assert.deepEqual(executionOutcomeFromAccess({ dependent: true, allowed: true,
    prerequisites: [{ link_id: 'link-1', coverage: 'declared_use', state: 'released_for_defined_use', released: true }] }),
  { outcome: 'allowed', coverage: 'declared_use', state: 'released_for_defined_use',
    byLink: { 'link-1': { coverage: 'declared_use', state: 'released_for_defined_use' } } });
  assert.deepEqual(executionOutcomeFromAccess({ dependent: false, allowed: true, prerequisites: [] }),
    { outcome: 'independent' });
  assert.deepEqual(executionOutcomeFromError({ code: 'release_prerequisite_not_met',
    message: 'Access requires a valid release of the linked handover dossier (state: not_released, the released perimeter does not cover the linked area).' }),
  { outcome: 'refused', reason: 'outside_perimeter' });
  assert.deepEqual(executionOutcomeFromError({ code: 'release_prerequisite_not_met',
    message: 'The start transition requires a valid release (state: unverifiable, the released revision does not record the linked area).' }),
  { outcome: 'refused', reason: 'revision_without_area' });
  assert.deepEqual(executionOutcomeFromError({ code: 'release_prerequisite_not_met',
    message: 'Access requires a valid release (state: not_released, basis: no_decision).' }),
  { outcome: 'refused', reason: 'not_met' });
  assert.deepEqual(executionOutcomeFromError({ code: 'MODULE_FORBIDDEN', status: 403 }),
    { outcome: 'unavailable', code: 'MODULE_FORBIDDEN' });
});

// Only a task carries its own transitions: the form follows the same rule the API
// enforces, so a WBS node or a deviation never offers an unreachable choice.
test('C-13 UX01: the requirements offered follow the target kind', () => {
  assert.deepEqual(executionRequirementsFor('task'), EXECUTION_REQUIREMENTS);
  assert.deepEqual(EXECUTION_REQUIREMENTS, ['access', 'start', 'submit', 'verify', 'reopen']);
  assert.deepEqual(executionRequirementsFor('wbs'), ['access']);
  assert.deepEqual(executionRequirementsFor('deviation'), ['access']);
});

test('C-13 UX01 (en): the link panel is part of the dossier detail', () => {
  const html = renderHandoverDetail({ dossier, selectedRevision: revision, canWrite: false,
    execution: { links: [link()], outcomes: { [executionOutcomeKey('task', 'task-1', 'start')]: allowed } },
    t: t('en') });
  assert.match(html, /data-handover-view="detail"/);
  assert.match(html, /data-handover-execution-links/);
  assert.match(html, /Synthetic task/);
  assert.doesNotMatch(renderHandoverDetail({ dossier, selectedRevision: revision, canWrite: false, t: t('en') }),
    /data-handover-execution-links/);
});

/* ---------- mount: list, create, revoke, denied module ---------- */

// The mount fills the target selects from the script, not from the markup: a
// stub that answers querySelector for the named selects lets a test read what the
// form actually offers. Without selectValues the panel is markup only.
function handoverRoot(selectValues = null) {
  let current = null;
  const selects = {};
  for (const name of ['refKind', 'refId', 'targetKind', 'targetId', 'requirement']) {
    if (selectValues && Object.hasOwn(selectValues, name)) {
      selects[`select[name="${name}"]`] = { name, value: selectValues[name], innerHTML: '', onchange: null };
    }
  }
  const root = {
    isConnected: true,
    selects,
    get firstElementChild() { return current; },
    get innerHTML() { return current?.innerHTML || ''; },
    set innerHTML(value) {
      const element = { innerHTML: value, onclick: null, onsubmit: null,
        querySelector: selector => selects[selector] || null };
      Object.defineProperty(element, 'isConnected', { get: () => root.isConnected && current === element });
      current = element;
    },
  };
  root.innerHTML = '';
  return root;
}

const flush = () => new Promise(resolve => setImmediate(resolve));
const apiError = (code, message = 'Synthetic refusal.') => Object.assign(new Error(message), { code });

function executionApi(overrides = {}) {
  const calls = { links: [], access: [], created: [], revoked: [], tasks: 0, deviations: [], states: [], releases: [] };
  let links = [link()];
  const api = {
    listHandoverDossiers: async () => [dossier],
    getHandoverDossier: async () => dossier,
    getHandoverRevision: async () => revision,
    getHandoverAttestations: async () => null,
    listHandoverReleases: async () => ({ decisions: [] }),
    getHandoverReleaseState: async () => null,
    reauthenticate: async () => ({}),
    recordHandoverReleaseState: async (site, dossierId, input) => {
      calls.states.push([site, dossierId, input]);
      return null;
    },
    listPlaces: async () => [], listAssets: async () => [], listAttachments: async () => [],
    listWbs: async () => [{ id: 'wbs-1', wbs_code: '1.2', description: 'Synthetic package' }],
    listTasks: async () => { calls.tasks += 1; return [{ id: 'task-1', title: 'Synthetic task', status: 'todo' }]; },
    listDeviations: async filters => {
      calls.deviations.push(filters);
      return [{ id: 'deviation-1', deviationNo: 'D-1', title: 'Synthetic deviation' }];
    },
    listHandoverExecutionLinks: async (site, dossierId) => {
      calls.links.push([site, dossierId]);
      return { dossier_id: dossierId, links };
    },
    handoverExecutionAccess: async () => ({ dependent: true, allowed: true, prerequisites: [{ link_id: 'link-1',
      coverage: 'perimeter', state: 'released_with_restrictions', released: true }] }),
    createHandoverExecutionLink: async (site, dossierId, input) => {
      calls.created.push([site, dossierId, input]);
      links = [link({ id: 'link-3' }), ...links];
      return link({ id: 'link-3' });
    },
    revokeHandoverExecutionLink: async (site, dossierId, linkId, input) => {
      calls.revoked.push([site, dossierId, linkId, input]);
      links = links.map(row => row.id === linkId
        ? { ...row, active: false, revoked_at: '2030-02-03T08:00:00.000Z', revoke_reason: input.reason } : row);
      return links.find(row => row.id === linkId);
    },
    ...overrides,
  };
  // Every read of the access check is counted, whether the test overrides the
  // answer or not: the number of checks is part of what the panel must do.
  const accessCheck = api.handoverExecutionAccess;
  api.handoverExecutionAccess = async (siteId, options) => {
    calls.access.push([siteId, options.targetKind, options.targetId, options.requirement]);
    return await accessCheck(siteId, options);
  };
  return { api, calls, links: () => links };
}

async function openDossier(root) {
  await flush();
  await root.firstElementChild.onclick({ target: { closest: () => ({ dataset: { handoverAction: 'open', id: dossier.id } }) } });
  await flush();
}

function formStub(operation, elements, dataset = {}) {
  return { dataset: { handoverForm: operation, ...dataset }, elements };
}

test('C-13 UX01 (it): the mount reads the link list and the outcome from the server', async () => {
  const { api, calls } = executionApi();
  const root = handoverRoot();
  mountHandoverDossiers(root, { api, site: 'site-1', role: 'owner', t: t('it'),
    errorMessage: error => error.code === 'MODULE_FORBIDDEN' ? messages.it.moduleUnavailable : 'apiError' });
  await openDossier(root);
  assert.deepEqual(calls.links, [['site-1', 'dossier-1']]);
  assert.deepEqual(calls.access, [['site-1', 'task', 'task-1', 'start']]);
  assert.match(root.innerHTML, /data-handover-execution-links/);
  assert.match(root.innerHTML, /data-execution-outcome="allowed"/);
  assert.ok(root.innerHTML.includes(messages.it.executionLinkCoveredPerimeter));
});

// The outcome travels with the target and the requirement, not with the area: two
// areas of the same target are one check, and every active prerequisite must hold.
test('C-13 UX01 (it): two links on the same target ask for one outcome', async () => {
  const second = link({ id: 'link-4', scope: { kind: 'asset', ref_id: 'asset-1', label: 'Synthetic pump', status: 'active' } });
  const { api, calls } = executionApi();
  api.listHandoverExecutionLinks = async (site, dossierId) => ({ dossier_id: dossierId, links: [link(), second] });
  const root = handoverRoot();
  mountHandoverDossiers(root, { api, site: 'site-1', role: 'owner', t: t('it') });
  await openDossier(root);
  assert.equal(calls.access.length, 1);
  assert.equal((root.innerHTML.match(/data-execution-outcome="allowed"/g) || []).length, 2);
});

test('C-13 UX01 (it): a link is declared on the current published revision', async () => {
  const { api, calls } = executionApi();
  const root = handoverRoot();
  mountHandoverDossiers(root, { api, site: 'site-1', role: 'owner', t: t('it') });
  await openDossier(root);
  // The choices come from the modules the server let this caller read.
  assert.equal(calls.tasks, 1);
  const form = formStub('execution-link', {
    targetKind: { value: 'task' }, targetId: { value: 'task-1' },
    requirement: { value: 'start' }, scope: { value: 'place:place-1' },
  });
  await root.firstElementChild.onsubmit({ preventDefault() {}, target: { closest: () => form } });
  await flush();
  assert.deepEqual(calls.created, [['site-1', 'dossier-1', {
    revisionId: revision.id, scopeKind: 'place', scopeRefId: 'place-1',
    targetKind: 'task', targetId: 'task-1', requirement: 'start',
  }]]);
  // The list is read again before the panel is painted: no optimistic row.
  assert.equal(calls.links.length, 2);
  // And the outcome is asked again, because it is never copied from the first read.
  assert.equal(calls.access.length, 2);
});

test('C-13 UX01 (it): revoking asks for a confirmation and a reason first', async () => {
  const { api, calls } = executionApi();
  const root = handoverRoot();
  mountHandoverDossiers(root, { api, site: 'site-1', role: 'owner', t: t('it') });
  await openDossier(root);
  // Nothing is revoked by the first click: it only opens the confirmation.
  await root.firstElementChild.onclick({ target: { closest: () => ({ dataset: {
    handoverAction: 'revoke-execution-link', id: 'link-1' } }) } });
  assert.equal(calls.revoked.length, 0);
  assert.match(root.innerHTML, /data-handover-form="revoke-execution-link"/);
  assert.ok(root.innerHTML.includes(messages.it.executionLinkRevokeConfirm));
  assert.ok(root.innerHTML.includes(messages.it.executionLinkRevokeReason));

  const form = formStub('revoke-execution-link', { reason: { value: 'Synthetic withdrawal.' } },
    { executionLinkId: 'link-1' });
  await root.firstElementChild.onsubmit({ preventDefault() {}, target: { closest: () => form } });
  await flush();
  assert.deepEqual(calls.revoked, [['site-1', 'dossier-1', 'link-1', { reason: 'Synthetic withdrawal.' }]]);
  assert.match(root.innerHTML, /data-link-active="false"/);
  assert.match(root.innerHTML, /Synthetic withdrawal\./);
});

// A module the caller may not read: the targets are not offered and the refusal
// is stated instead of appearing as "no records".
test('C-13 R01 (it): a denied target module is named in the form and in the list', async () => {
  const { api } = executionApi({
    listTasks: async () => { throw apiError('MODULE_FORBIDDEN'); },
  });
  const root = handoverRoot();
  mountHandoverDossiers(root, { api, site: 'site-1', role: 'owner', t: t('it') });
  await openDossier(root);
  assert.match(root.innerHTML, /data-execution-target-kind-denied="task"/);
  assert.ok(root.innerHTML.includes(messages.it.executionLinksModuleDenied));
  assert.doesNotMatch(root.innerHTML, /Synthetic task · todo/);
  // The other modules keep their targets.
  assert.match(root.innerHTML, /1\.2 · Synthetic package/);
});

test('C-13 R01 (it): a denied read of the links is stated and shows no stored link', async () => {
  const { api } = executionApi({
    listHandoverExecutionLinks: async () => { throw apiError('MODULE_FORBIDDEN'); },
  });
  const root = handoverRoot();
  mountHandoverDossiers(root, { api, site: 'site-1', role: 'viewer', t: t('it'),
    errorMessage: error => error.code === 'MODULE_FORBIDDEN' ? messages.it.moduleUnavailable : 'apiError' });
  await openDossier(root);
  assert.match(root.innerHTML, /data-execution-links-error/);
  assert.ok(root.innerHTML.includes(messages.it.moduleUnavailable));
  assert.match(root.innerHTML, /data-execution-links-empty/);
  assert.doesNotMatch(root.innerHTML, /data-execution-link-id="link-1"/);
});

// A refused prerequisite reaches the panel as the server reported it, next to the
// coverage sentence the card asks to make explicit.
test('C-13 R01 (it): a target outside the perimeter is shown as refused', async () => {
  const { api } = executionApi({
    handoverExecutionAccess: async () => {
      throw apiError('release_prerequisite_not_met',
        'Access requires a valid release of the linked handover dossier (state: released_with_restrictions, the released perimeter does not cover the linked area).');
    },
  });
  const root = handoverRoot();
  mountHandoverDossiers(root, { api, site: 'site-1', role: 'viewer', t: t('it') });
  await openDossier(root);
  assert.match(root.innerHTML, /data-execution-outcome="refused"/);
  assert.match(root.innerHTML, /data-execution-refusal="outside_perimeter"/);
  assert.ok(root.innerHTML.includes(messages.it.executionLinkOutsidePerimeter));
  // A reader sees the outcome and cannot revoke anything.
  assert.doesNotMatch(root.innerHTML, /data-handover-form="revoke-execution-link"/);
});

/* ---------- per-link outcome, release mutations, paginated targets ---------- */

const rowOf = (html, id) => {
  const start = html.indexOf(`<tr data-execution-link-id="${id}"`);
  return start < 0 ? '' : html.slice(start, html.indexOf('</tr>', start));
};

function releasedState(overrides = {}) {
  return {
    state: 'released_with_restrictions', basis: null, expiresAt: null, expired: false,
    decision: { id: 'decision-1', revision_number: 1, outcome: 'released_with_restrictions',
      validity: { indefinite: true }, validity_timezone: 'Europe/Rome',
      decided_at: '2030-02-01T09:00:00.000Z', decided_by_id: 'user-owner' },
    events: [],
    ...overrides,
  };
}

function deviationPage(from, count) {
  return Array.from({ length: count }, (_, index) => {
    const number = from + index + 1;
    return { id: `deviation-${number}`, deviationNo: `D-${number}`, title: `Synthetic deviation ${number}` };
  });
}

// C-13 UX02: the access check answers for the whole target, but the coverage and
// the state describe the dossier of one link. A link declared by another dossier
// is returned first here, exactly as the server orders by creation: its narrow
// perimeter must not be shown on the row of the link covered by declared use.
for (const language of ['it', 'en']) {
  test(`C-13 UX02 (${language}): each row shows the coverage of its own link`, () => {
    const payload = { dependent: true, allowed: true, prerequisites: [
      { link_id: 'link-2', dossier_id: 'dossier-2', coverage: 'perimeter', state: 'released_with_restrictions', released: true },
      { link_id: 'link-1', dossier_id: 'dossier-1', coverage: 'declared_use', state: 'released_for_defined_use', released: true },
    ] };
    // The aggregate is kept for the check itself...
    assert.deepEqual(executionOutcomeFromAccess(payload), {
      outcome: 'allowed', coverage: 'perimeter', state: 'released_with_restrictions',
      byLink: {
        'link-2': { coverage: 'perimeter', state: 'released_with_restrictions' },
        'link-1': { coverage: 'declared_use', state: 'released_for_defined_use' },
      },
    });
    const other = link({ id: 'link-2', dossier_id: 'dossier-2',
      scope: { kind: 'place', ref_id: 'place-9', label: 'Synthetic yard', status: 'active' } });
    const html = renderHandoverExecutionLinks({
      links: [link(), other],
      outcomes: { [executionOutcomeKey('task', 'task-1', 'start')]: executionOutcomeFromAccess(payload) },
      currentRevision: revision, t: t(language),
    });
    // ...and every row reads the entry that names its own link.
    assert.match(rowOf(html, 'link-1'), /data-execution-coverage="declared_use"/);
    assert.ok(rowOf(html, 'link-1').includes(messages[language].executionLinkCoveredDeclaredUse));
    assert.ok(rowOf(html, 'link-1').includes(messages[language].releaseOutcomeDefinedUse));
    assert.match(rowOf(html, 'link-2'), /data-execution-coverage="perimeter"/);
    assert.ok(rowOf(html, 'link-2').includes(messages[language].executionLinkCoveredPerimeter));
    assert.ok(rowOf(html, 'link-2').includes(messages[language].releaseOutcomeRestricted));
    assert.ok(!rowOf(html, 'link-1').includes(messages[language].executionLinkCoveredPerimeter));
  });
}

test('C-13 UX02 (it): a link of another dossier does not lend its coverage to the row', async () => {
  const other = link({ id: 'link-2', dossier_id: 'dossier-2',
    scope: { kind: 'place', ref_id: 'place-9', label: 'Synthetic yard', status: 'active' } });
  const { api, calls } = executionApi({
    listHandoverExecutionLinks: async (site, dossierId) => ({ dossier_id: dossierId, links: [link(), other] }),
    handoverExecutionAccess: async () => ({ dependent: true, allowed: true, prerequisites: [
      { link_id: 'link-2', dossier_id: 'dossier-2', coverage: 'perimeter', state: 'released_with_restrictions', released: true },
      { link_id: 'link-1', dossier_id: 'dossier-1', coverage: 'declared_use', state: 'released_for_defined_use', released: true },
    ] }),
  });
  const root = handoverRoot();
  mountHandoverDossiers(root, { api, site: 'site-1', role: 'owner', t: t('it') });
  await openDossier(root);
  // One check per target and requirement: the rows share the answer, not the detail.
  assert.equal(calls.access.length, 1);
  assert.match(rowOf(root.innerHTML, 'link-1'), /data-execution-coverage="declared_use"/);
  assert.match(rowOf(root.innerHTML, 'link-2'), /data-execution-coverage="perimeter"/);
  assert.ok(root.innerHTML.includes(messages.it.executionLinkCoveredDeclaredUse));
});

// C-13 UX02: a suspension and a revocation change what the access check answers,
// so the outcomes are asked again before the panel is painted: the previous
// "prerequisite met" cannot survive a release the server already refuses.
for (const operation of ['release-suspend', 'release-revoke']) {
  test(`C-13 UX02 (it): ${operation} refreshes the execution outcomes before painting`, async () => {
    let refused = false;
    const nextState = operation === 'release-suspend' ? 'suspended' : 'revoked';
    const { api, calls } = executionApi({
      getHandoverReleaseState: async () => releasedState({ state: refused ? nextState : 'released_with_restrictions' }),
      recordHandoverReleaseState: async (site, dossierId, input) => {
        calls.states.push([site, dossierId, input]);
        refused = true;
        return releasedState({ state: nextState });
      },
      handoverExecutionAccess: async () => {
        if (refused) {
          throw apiError('release_prerequisite_not_met',
            'Access requires a valid release of the linked handover dossier (state: suspended, basis: suspended).');
        }
        return { dependent: true, allowed: true, prerequisites: [
          { link_id: 'link-1', dossier_id: 'dossier-1', coverage: 'perimeter', state: 'released_with_restrictions', released: true },
        ] };
      },
    });
    const root = handoverRoot();
    mountHandoverDossiers(root, { api, site: 'site-1', role: 'owner', t: t('it') });
    await openDossier(root);
    assert.match(root.innerHTML, /data-execution-outcome="allowed"/);
    assert.equal(calls.access.length, 1);
    const form = formStub(operation, {
      reason: { value: 'Synthetic safety hold.' }, password: { value: 'synthetic-password' }, suspendedUntil: { value: '' },
    });
    await root.firstElementChild.onsubmit({ preventDefault() {}, target: { closest: () => form } });
    await flush();
    assert.equal(calls.states.length, 1);
    // The outcome was read again, and the panel no longer claims the prerequisite.
    assert.equal(calls.access.length, 2);
    assert.match(root.innerHTML, /data-execution-outcome="refused"/);
    assert.ok(root.innerHTML.includes(messages.it.executionLinkOutcomeRefused));
    assert.doesNotMatch(root.innerHTML, /data-execution-outcome="allowed"/);
    // The effective state is the one the server just recorded.
    assert.match(root.innerHTML, new RegExp(`data-release-state="${nextState}"`));
  });
}

// C-13 UX02: a release decision is what a refused prerequisite is waiting for:
// the outcomes already read are asked again before the panel is painted, so the
// refusal does not outlive the decision that lifts it.
test('C-13 UX02 (it): release-decision refreshes the execution outcomes before painting', async () => {
  let released = false;
  const { api, calls } = executionApi({
    getHandoverReleaseState: async () => (released ? releasedState() : releasedState({ decision: null, state: 'not_released' })),
    handoverExecutionAccess: async () => {
      if (!released) {
        throw apiError('release_prerequisite_not_met',
          'Access requires a valid release (state: not_released, basis: no_decision).');
      }
      return { dependent: true, allowed: true, prerequisites: [
        { link_id: 'link-1', dossier_id: 'dossier-1', coverage: 'perimeter', state: 'released_with_restrictions', released: true },
      ] };
    },
  });
  api.createHandoverRelease = async (site, dossierId, input) => { calls.releases.push([site, dossierId, input]); released = true; };
  const root = handoverRoot();
  mountHandoverDossiers(root, { api, site: 'site-1', role: 'owner', t: t('it') });
  await openDossier(root);
  assert.match(root.innerHTML, /data-execution-outcome="refused"/);
  assert.equal(calls.access.length, 1);
  const form = formStub('release-decision', {
    outcome: { value: 'released_with_restrictions' }, validityKind: { value: 'indefinite' }, validityUntil: { value: '' },
    conditions: { value: '' }, measures: { value: '' }, scope: [{ value: 'place:place-1', checked: true }],
    userRole: [{ value: 'owner', checked: true }], userIds: { value: '' }, residualActions: { value: '' },
  });
  await root.firstElementChild.onsubmit({ preventDefault() {}, target: { closest: () => form } });
  await flush();
  assert.equal(calls.releases.length, 1);
  assert.equal(calls.access.length, 2);
  assert.match(root.innerHTML, /data-execution-outcome="allowed"/);
  assert.ok(root.innerHTML.includes(messages.it.executionLinkOutcomeAllowed));
  assert.doesNotMatch(root.innerHTML, /data-execution-outcome="refused"/);
});

// C-13 UX02: the server applies LIMIT and OFFSET to the deviations, so the loader
// follows the pages instead of offering the first answer as the whole site.
test('C-13 UX02 (it): the deviation selector follows the pages of the server', async () => {
  const { api, calls } = executionApi({
    listDeviations: async filters => {
      calls.deviations.push(filters);
      return filters.offset === 0 ? deviationPage(0, 200) : deviationPage(200, 1);
    },
  });
  const root = handoverRoot({ targetKind: 'deviation', targetId: '' });
  mountHandoverDossiers(root, { api, site: 'site-1', role: 'owner', t: t('it') });
  await openDossier(root);
  assert.deepEqual(calls.deviations.map(filters => [filters.site_id, filters.limit, filters.offset]),
    [['site-1', 200, 0], ['site-1', 200, 200]]);
  // The deviation after the first page is reachable from the form.
  const options = root.selects['select[name="targetId"]'].innerHTML;
  assert.match(options, /D-201 · Synthetic deviation 201/);
  assert.match(options, /D-1 · Synthetic deviation 1<\/option>/);
  assert.doesNotMatch(root.innerHTML, /data-execution-target-kind-partial/);
});

test('C-13 UX02 (it): a list that reaches the page cap is stated as partial', async () => {
  const { api, calls } = executionApi({
    listDeviations: async filters => {
      calls.deviations.push(filters);
      return deviationPage(filters.offset, 200);
    },
  });
  const root = handoverRoot({ targetKind: 'deviation', targetId: '' });
  mountHandoverDossiers(root, { api, site: 'site-1', role: 'owner', t: t('it') });
  await openDossier(root);
  assert.equal(calls.deviations.length, 20);
  // A partial answer is never displayed as the complete list of the site.
  assert.match(root.innerHTML, /data-execution-target-kind-partial="deviation"/);
  assert.ok(root.innerHTML.includes(messages.it.executionLinksTargetsPartial));
  // The module is readable: only the pages read so far are offered.
  assert.match(root.innerHTML, /data-handover-form="execution-link"/);
  assert.match(root.selects['select[name="targetId"]'].innerHTML, /D-4000 · Synthetic deviation 4000/);
});

/* ---------- unsaved input survives every re-render (C-13 UX03) ---------- */

// renderDetail() replaces the markup at the end of every read. This stub keeps a
// tiny parsed view of the painted detail: forms, their fields, the focused control
// and a caret, which is all the input model is allowed to depend on.
const DETAIL_FIELD_SELECTOR = 'input[name], select[name], textarea[name]';

const decodeHtml = value => String(value ?? '')
  .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<')
  .replace(/&gt;/g, '>').replace(/&amp;/g, '&');

function htmlAttributes(text) {
  const attributes = {};
  for (const match of text.matchAll(/([a-zA-Z_:-]+)="([^"]*)"/g)) attributes[match[1]] = decodeHtml(match[2]);
  for (const match of text.matchAll(/(?:^|\s)(checked|selected|disabled)(?=[\s/>])/g)) attributes[match[1]] = true;
  return attributes;
}

function parseOptionMarkup(html) {
  return [...html.matchAll(/<option\b([^>]*)>([\s\S]*?)<\/option>/g)].map(match => {
    const attributes = htmlAttributes(match[1]);
    return { value: attributes.value ?? decodeHtml(match[2]).trim(), selected: Boolean(attributes.selected) };
  });
}

function makeField(spec, documentRef) {
  const field = {
    name: spec.name, type: spec.type, tagName: spec.tagName,
    value: spec.value, checked: Boolean(spec.checked),
    selectionStart: 0, selectionEnd: 0, onchange: null,
    ownerDocument: documentRef,
    focus() { documentRef.activeElement = field; },
    setSelectionRange(start, end) { field.selectionStart = start; field.selectionEnd = end; },
    querySelectorAll() { return []; },
  };
  return field;
}

function makeSelectField(spec, documentRef) {
  const select = makeField({ ...spec, type: 'select-one', tagName: 'SELECT' }, documentRef);
  select.options = spec.options || [];
  select.value = select.options.find(option => option.selected)?.value ?? select.options[0]?.value ?? '';
  select.querySelectorAll = selector => (selector === 'option' ? select.options : []);
  Object.defineProperty(select, 'innerHTML', {
    get() { return select.options.map(option => `<option value="${option.value}">${option.value}</option>`).join(''); },
    set(markup) {
      select.options = parseOptionMarkup(markup);
      select.value = select.options.find(option => option.selected)?.value ?? select.options[0]?.value ?? '';
    },
  });
  return select;
}

function parseFormFields(body, documentRef) {
  const found = [];
  for (const match of body.matchAll(/<input\b([^>]*)>/g)) {
    const attributes = htmlAttributes(match[1]);
    found.push({ at: match.index, spec: { name: attributes.name, type: attributes.type || 'text',
      tagName: 'INPUT', value: attributes.value ?? '', checked: Boolean(attributes.checked) } });
  }
  for (const match of body.matchAll(/<textarea\b([^>]*)>([\s\S]*?)<\/textarea>/g)) {
    const attributes = htmlAttributes(match[1]);
    found.push({ at: match.index, spec: { name: attributes.name, type: 'textarea',
      tagName: 'TEXTAREA', value: decodeHtml(match[2]), checked: false } });
  }
  for (const match of body.matchAll(/<select\b([^>]*)>([\s\S]*?)<\/select>/g)) {
    const attributes = htmlAttributes(match[1]);
    found.push({ at: match.index, spec: { name: attributes.name, tagName: 'SELECT',
      options: parseOptionMarkup(match[2]) } });
  }
  found.sort((left, right) => left.at - right.at);
  return found.map(entry => (entry.spec.tagName === 'SELECT'
    ? makeSelectField(entry.spec, documentRef) : makeField(entry.spec, documentRef)));
}

function makeDetailContainer(documentRef) {
  let parsed = { html: '', forms: [], fields: [] };
  const parse = html => {
    const forms = [...html.matchAll(/<form\b([^>]*)>([\s\S]*?)<\/form>/g)].map(match => {
      const attributes = htmlAttributes(match[1]);
      const fields = parseFormFields(match[2], documentRef);
      const elements = Object.create(null);
      for (const field of fields) if (!(field.name in elements)) elements[field.name] = field;
      const form = {
        dataset: { handoverForm: attributes['data-handover-form'], handoverEntity: attributes['data-handover-entity'] },
        fields, children: [], elements,
        appendChild(node) { form.children.push(node); },
        contains(node) { return fields.includes(node); },
        querySelectorAll(selector) {
          if (selector === DETAIL_FIELD_SELECTOR) return fields;
          const checked = /^\[name="([^"]+)"\]:checked$/.exec(selector);
          if (checked) return fields.filter(field => field.name === checked[1] && field.checked);
          return [];
        },
      };
      return form;
    });
    parsed = { html, forms, fields: forms.flatMap(form => form.fields) };
  };
  const container = {
    onclick: null, onsubmit: null, ownerDocument: documentRef,
    get innerHTML() { return parsed.html; },
    set innerHTML(value) { parse(String(value)); },
    querySelectorAll(selector) {
      if (selector === '[data-handover-form]') return parsed.forms;
      if (selector === DETAIL_FIELD_SELECTOR) return parsed.fields;
      return [];
    },
    querySelector(selector) {
      const named = /^select\[name="([^"]+)"\]$/.exec(selector);
      if (!named) return null;
      return parsed.fields.find(field => field.tagName === 'SELECT' && field.name === named[1]) || null;
    },
  };
  return container;
}

function inputRoot() {
  const documentRef = {
    activeElement: null,
    createElement(tagName) { return { tagName: String(tagName).toUpperCase(), className: '', dataset: {}, textContent: '' }; },
  };
  let current = null;
  const root = {
    isConnected: true, document: documentRef,
    get firstElementChild() { return current; },
    get innerHTML() { return current?.innerHTML || ''; },
    set innerHTML(value) {
      const element = makeDetailContainer(documentRef);
      element.innerHTML = value;
      Object.defineProperty(element, 'isConnected', { get: () => root.isConnected && current === element });
      current = element;
    },
  };
  root.innerHTML = '';
  return root;
}

const detailForm = (root, operation) => (root.firstElementChild.querySelectorAll('[data-handover-form]') || [])
  .find(form => form.dataset.handoverForm === operation) || null;
const formFields = (form, name) => (form?.fields || []).filter(field => field.name === name);
const formField = (form, name, index = 0) => formFields(form, name)[index] || null;

// Typing is modelled as the field value and the caret the user is holding; the
// panel may only read them, never invent them.
function typeIn(form, name, text, caret = text.length) {
  const field = formField(form, name);
  field.value = text;
  field.focus();
  field.setSelectionRange(caret, caret);
  return field;
}

// C-13 UX03: the detail is editable while the target choices are still loading in
// the background. The render that completes the load must not discard the draft.
for (const language of ['it', 'en']) {
  test(`C-13 UX03 (${language}): the draft written while the targets load survives the re-render`, async () => {
    let releaseTargets = () => {};
    const gate = new Promise(resolve => { releaseTargets = resolve; });
    const { api } = executionApi({
      listTasks: async () => {
        await gate;
        return [{ id: 'task-1', title: 'Synthetic task', status: 'todo' }];
      },
    });
    const root = inputRoot();
    mountHandoverDossiers(root, { api, site: 'site-1', role: 'owner', t: t(language) });
    await openDossier(root);
    // The detail is painted before the targets answer, and the user types in it.
    typeIn(detailForm(root, 'release-decision'), 'conditions', 'Bozza scritta mentre caricano i target');
    assert.equal(formField(detailForm(root, 'rename-dossier'), 'title').value, dossier.title);
    releaseTargets();
    await flush();
    await flush();
    // The text survives the render that completes the load...
    assert.equal(formField(detailForm(root, 'release-decision'), 'conditions').value,
      'Bozza scritta mentre caricano i target');
    // ...and a field the user did not touch keeps the value the server painted.
    assert.equal(formField(detailForm(root, 'rename-dossier'), 'title').value, dossier.title);
  });
}

// C-13 UX03: every asynchronous call that ends in renderDetail() is covered by the
// same model, not only the target loader: a suspend note being written survives a
// reload of the execution outcomes caused by another form.
for (const language of ['it', 'en']) {
  test(`C-13 UX03 (${language}): the suspend form keeps its values across a reload of the outcomes`, async () => {
    const { api, calls } = executionApi({
      getHandoverReleaseState: async () => releasedState(),
      createHandoverRelease: async () => {},
    });
    const root = inputRoot();
    mountHandoverDossiers(root, { api, site: 'site-1', role: 'owner', t: t(language) });
    await openDossier(root);
    typeIn(detailForm(root, 'release-suspend'), 'reason', 'Sospensione in corso di scrittura');
    const releaseForm = detailForm(root, 'release-decision');
    formField(releaseForm, 'conditions').value = 'Condizione inviata al server';
    const before = calls.access.length;
    await root.firstElementChild.onsubmit({ preventDefault() {}, target: { closest: () => releaseForm } });
    await flush();
    // The outcomes were read again by the release decision...
    assert.equal(calls.access.length, before + 1);
    // ...and the note of the other form is still there, untouched.
    assert.equal(formField(detailForm(root, 'release-suspend'), 'reason').value, 'Sospensione in corso di scrittura');
    // The form whose content was sent is not a draft any more: it is painted empty.
    assert.equal(formField(detailForm(root, 'release-decision'), 'conditions').value, '');
  });
}

// C-13 UX03: identity belongs to the revision, not to the form's position. An
// unsaved edit therefore stays with draft A while draft B is selected and comes
// back only when A is selected again.
test('C-13 UX03: two draft revisions never exchange their unsaved input', async () => {
  const draftA = { ...revision, id: 'draft-a', revision: 2, status: 'draft',
    title: 'Draft A', intended_use: 'Server text A' };
  const draftB = { ...revision, id: 'draft-b', revision: 3, status: 'draft',
    title: 'Draft B', intended_use: 'Server text B' };
  const drafts = { [draftA.id]: draftA, [draftB.id]: draftB };
  const draftDossier = { ...dossier, current_revision_id: draftA.id, revisions: [draftB, draftA] };
  const { api } = executionApi({
    getHandoverDossier: async () => draftDossier,
    getHandoverRevision: async (site, dossierId, id) => drafts[id],
  });
  const root = inputRoot();
  mountHandoverDossiers(root, { api, site: 'site-1', role: 'owner', t: t('it') });
  await openDossier(root);
  assert.equal(detailForm(root, 'edit-revision').dataset.handoverEntity, 'revision:draft-a');
  typeIn(detailForm(root, 'edit-revision'), 'intendedUse', 'Unsaved text belonging to A');

  await root.firstElementChild.onclick({ target: { closest: () => ({ dataset: {
    handoverAction: 'open-revision', id: draftB.id } }) } });
  await flush();
  assert.equal(detailForm(root, 'edit-revision').dataset.handoverEntity, 'revision:draft-b');
  assert.equal(formField(detailForm(root, 'edit-revision'), 'title').value, 'Draft B');
  assert.equal(formField(detailForm(root, 'edit-revision'), 'intendedUse').value, 'Server text B');

  await root.firstElementChild.onclick({ target: { closest: () => ({ dataset: {
    handoverAction: 'open-revision', id: draftA.id } }) } });
  await flush();
  assert.equal(detailForm(root, 'edit-revision').dataset.handoverEntity, 'revision:draft-a');
  assert.equal(formField(detailForm(root, 'edit-revision'), 'intendedUse').value,
    'Unsaved text belonging to A');
});

// C-13 UX03: the loader can repaint after submission and before the write fails.
// The submitted snapshot outlives that paint and is restored in full with the
// error instead of being mistaken for a draft already discarded.
test('C-13 UX03: a release refused after the targets repaint retains all submitted fields', async () => {
  let releaseTargets = () => {};
  let rejectRelease = () => {};
  const targetGate = new Promise(resolve => { releaseTargets = resolve; });
  const writeGate = new Promise((resolve, reject) => { rejectRelease = reject; });
  const { api } = executionApi({
    listTasks: async () => {
      await targetGate;
      return [{ id: 'task-1', title: 'Synthetic task', status: 'todo' }];
    },
    createHandoverRelease: async () => writeGate,
  });
  const root = inputRoot();
  mountHandoverDossiers(root, { api, site: 'site-1', role: 'owner', t: t('it') });
  await openDossier(root);
  const form = detailForm(root, 'release-decision');
  formField(form, 'outcome').value = 'released_for_defined_use';
  formField(form, 'conditions').value = 'Submitted conditions';
  formField(form, 'measures').value = 'Submitted measures';
  formField(form, 'userIds').value = 'synthetic-user-1';
  const submission = root.firstElementChild.onsubmit({ preventDefault() {}, target: { closest: () => form } });

  releaseTargets();
  await flush();
  await flush();
  await flush();
  // The intermediate render really happened: the execution form is now offered.
  assert.ok(detailForm(root, 'execution-link'));
  rejectRelease(apiError('SYNTHETIC_WRITE_REFUSED', 'Synthetic release write refused.'));
  await submission;
  await flush();

  const restored = detailForm(root, 'release-decision');
  assert.equal(formField(restored, 'outcome').value, 'released_for_defined_use');
  assert.equal(formField(restored, 'conditions').value, 'Submitted conditions');
  assert.equal(formField(restored, 'measures').value, 'Submitted measures');
  assert.equal(formField(restored, 'userIds').value, 'synthetic-user-1');
  assert.match(root.innerHTML, /role="alert"/);
  assert.ok(root.innerHTML.includes('Synthetic release write refused.'));
});

// C-13 UX03: success is the other terminal outcome. The snapshot is discarded,
// the clean server paint wins, and an unrelated later render cannot resurrect it.
test('C-13 UX03: a successful release discards its snapshot across later renders', async () => {
  const { api, calls } = executionApi({
    createHandoverRelease: async (site, dossierId, input) => { calls.releases.push([site, dossierId, input]); },
  });
  const root = inputRoot();
  mountHandoverDossiers(root, { api, site: 'site-1', role: 'owner', t: t('it') });
  await openDossier(root);
  const form = detailForm(root, 'release-decision');
  formField(form, 'conditions').value = 'Conditions already accepted';
  formField(form, 'measures').value = 'Measures already accepted';
  await root.firstElementChild.onsubmit({ preventDefault() {}, target: { closest: () => form } });
  await flush();
  assert.equal(calls.releases.length, 1);
  assert.equal(formField(detailForm(root, 'release-decision'), 'conditions').value, '');
  assert.equal(formField(detailForm(root, 'release-decision'), 'measures').value, '');

  await root.firstElementChild.onclick({ target: { closest: () => ({ dataset: {
    handoverAction: 'revoke-execution-link', id: 'link-1' } }) } });
  assert.match(root.innerHTML, /data-handover-form="revoke-execution-link"/);
  assert.equal(formField(detailForm(root, 'release-decision'), 'conditions').value, '');
  assert.equal(formField(detailForm(root, 'release-decision'), 'measures').value, '');
});

// C-13 UX03: when the server changed the same field meanwhile, the user's input
// wins but the difference is stated in the form, never hidden.
for (const language of ['it', 'en']) {
  test(`C-13 UX03 (${language}): a server value changed while typing keeps the input and states the difference`, async () => {
    let title = 'Synthetic handover';
    let intendedUse = 'Delivery documentation';
    const draft = () => ({ ...revision, status: 'draft', title, intended_use: intendedUse });
    const { api } = executionApi({
      getHandoverRevision: async () => draft(),
      getHandoverDossier: async () => ({ ...dossier, current_revision: draft() }),
    });
    const root = inputRoot();
    mountHandoverDossiers(root, { api, site: 'site-1', role: 'owner', t: t(language) });
    await openDossier(root);
    typeIn(detailForm(root, 'edit-revision'), 'title', 'Titolo scritto da me');
    // Meanwhile another caller changes the same revision on the server.
    title = 'Synthetic handover revised';
    intendedUse = 'Delivery documentation, second issue';
    await root.firstElementChild.onclick({ target: { closest: () => ({ dataset: {
      handoverAction: 'open-revision', id: revision.id } }) } });
    await flush();
    const form = detailForm(root, 'edit-revision');
    // The user's text stays...
    assert.equal(formField(form, 'title').value, 'Titolo scritto da me');
    // ...and the difference is stated in the form, without blocking the field.
    assert.equal(form.dataset.handoverInputConflict, 'true');
    const notice = form.children.find(node => node.dataset?.handoverInputConflict);
    assert.ok(notice, 'the form states the server change');
    assert.equal(notice.textContent, messages[language].handoverInputServerChanged);
    assert.equal(notice.className, 'note full');
    // A field the user did not touch follows the server.
    assert.equal(formField(form, 'intendedUse').value, 'Delivery documentation, second issue');
  });
}

// C-13 UX03: focus and caret are part of the same input state.
for (const language of ['it', 'en']) {
  test(`C-13 UX03 (${language}): focus and caret stay where the user left them`, async () => {
    let releaseTargets = () => {};
    const gate = new Promise(resolve => { releaseTargets = resolve; });
    const { api } = executionApi({
      listTasks: async () => { await gate; return [{ id: 'task-1', title: 'Synthetic task', status: 'todo' }]; },
    });
    const root = inputRoot();
    mountHandoverDossiers(root, { api, site: 'site-1', role: 'owner', t: t(language) });
    await openDossier(root);
    const typed = 'Condizioni con cursore';
    typeIn(detailForm(root, 'release-decision'), 'conditions', typed, 10);
    releaseTargets();
    await flush();
    await flush();
    const field = formField(detailForm(root, 'release-decision'), 'conditions');
    assert.equal(field.value, typed);
    assert.equal(root.document.activeElement, field);
    assert.equal(field.selectionStart, 10);
    assert.equal(field.selectionEnd, 10);
  });
}

// C-13 UX03: the model identifies a field by logical form entity, name and index,
// so a set of checkboxes is restored choice by choice, and a field the user never
// touched keeps following the server.
test('C-13 UX03: the input model restores by name and index and never invents a value', () => {
  const documentRef = { activeElement: null, createElement: () => ({ dataset: {} }) };
  const paint = html => {
    const container = makeDetailContainer(documentRef);
    container.innerHTML = html;
    return container;
  };
  const form = (title, note, checked) => `<div><form data-handover-form="edit-revision" data-handover-entity="revision:revision-test" class="form-grid">
    <label><input type="checkbox" name="scope" value="place:1"${checked ? ' checked' : ''}></label>
    <label><input type="checkbox" name="scope" value="place:2"></label>
    <label><input name="title" value="${title}"></label>
    <label><input name="note" value="${note}"></label>
  </form></div>`;

  const before = paint(form('server title', 'server note', false));
  // The server value as the panel painted it, before the user writes anything.
  const painted = readDetailServerValues(before);
  const fields = before.querySelectorAll(DETAIL_FIELD_SELECTOR);
  fields[1].checked = true;
  fields[3].value = 'typed by the user';
  const captured = captureDetailInput(before);

  // Another read paints a different server title; the note is unchanged.
  const after = paint(form('server title, second issue', 'server note', false));
  const restored = restoreDetailInput(after, captured, painted);
  const next = after.querySelectorAll(DETAIL_FIELD_SELECTOR);
  assert.equal(next[0].checked, false);
  assert.equal(next[1].checked, true);
  assert.equal(next[2].value, 'server title, second issue');
  assert.equal(next[3].value, 'typed by the user');
  // The changed title is untouched, the typed note did not change on the server:
  // there is no difference to state.
  assert.equal(restored.conflicts.size, 0);
  // The painted values are the server ones, not the user's text.
  assert.equal(restored.values.get('edit-revision@revision:revision-test|title#0'), 'server title, second issue');
  assert.equal(restored.values.get('edit-revision@revision:revision-test|note#0'), 'server note');
});

// C-13 UX03: the user chooses target kind "task", a task that is not the first, and
// the requirement "start", exactly the choices the server default never paints.
function chooseTaskLink(root) {
  const form = detailForm(root, 'execution-link');
  const kind = formField(form, 'targetKind');
  kind.value = 'task';
  // The browser emits the change when the user chooses the kind; the panel fills
  // the dependants from it.
  kind.onchange();
  formField(form, 'targetId').value = 'task-2';
  formField(form, 'requirement').value = 'start';
}

// C-13 UX03: the target kind is the driver of the target and of the requirement.
// The restore must put the driver back before the choices it fills, otherwise the
// dependants find the options of the server default and their choice is lost. The
// repaint is caused here by another form of the panel (the revocation
// confirmation), so the path is the one of every read.
for (const language of ['it', 'en']) {
  test(`C-13 UX03 (${language}): the dependent selects are restored after a redraw of the revoke confirmation`, async () => {
    let taskReads = 0;
    const { api, calls } = executionApi({
      listWbs: async () => [
        { id: 'wbs-1', wbs_code: '1.1', description: 'Synthetic package' },
        { id: 'wbs-2', wbs_code: '1.2', description: 'Synthetic package, second' },
      ],
      listTasks: async () => {
        taskReads += 1;
        return [
          { id: 'task-1', title: 'Synthetic task', status: 'todo' },
          { id: 'task-2', title: 'Synthetic task, second', status: 'todo' },
          { id: 'task-3', title: 'Synthetic task, third', status: 'todo' },
        ];
      },
    });
    const root = inputRoot();
    mountHandoverDossiers(root, { api, site: 'site-1', role: 'owner', t: t(language) });
    await openDossier(root);
    // The server default is the first kind (wbs) with its own requirement.
    assert.equal(formField(detailForm(root, 'execution-link'), 'targetKind').value, 'wbs');
    chooseTaskLink(root);
    const before = { tasks: taskReads, deviations: calls.deviations.length, links: calls.links.length, access: calls.access.length };
    // Opening the confirmation of a revocation repaints the whole detail from the
    // data already read: it is a render like any other, not a read.
    await root.firstElementChild.onclick({ target: { closest: () => ({ dataset: {
      handoverAction: 'revoke-execution-link', id: 'link-1' } }) } });
    assert.match(root.innerHTML, /data-handover-form="revoke-execution-link"/);
    const form = detailForm(root, 'execution-link');
    // The three choices are back, and neither the task nor the requirement fell
    // back to the default of the repainted kind.
    assert.equal(formField(form, 'targetKind').value, 'task');
    assert.equal(formField(form, 'targetId').value, 'task-2');
    assert.notEqual(formField(form, 'targetId').value, 'task-1');
    assert.equal(formField(form, 'requirement').value, 'start');
    assert.notEqual(formField(form, 'requirement').value, 'access');
    // The redraw asked the server for nothing: the loads of the flow are unchanged.
    assert.deepEqual({ tasks: taskReads, deviations: calls.deviations.length, links: calls.links.length, access: calls.access.length }, before);
    assert.equal(taskReads, 1);
  });
}

// C-13 UX03: a dependant painted before its driver cannot be put back in one
// pass, because its options do not exist yet. The model applies what is possible,
// emits the change of the driver, and puts the dependants back in the next pass.
test('C-13 UX03: the restore follows the dependency of the selects across passes', () => {
  const documentRef = { activeElement: null, createElement: () => ({ dataset: {} }) };
  const paint = html => {
    const container = makeDetailContainer(documentRef);
    container.innerHTML = html;
    return container;
  };
  // The dependants come first on purpose: a single pass in document order would
  // meet them before the driver has refilled their options.
  const form = ({ targets, requirements }) => `<form data-handover-form="execution-link">
    <select name="requirement">${requirements.map(value => `<option value="${value}">${value}</option>`).join('')}</select>
    <select name="targetId">${targets.map(value => `<option value="${value}">${value}</option>`).join('')}</select>
    <select name="targetKind"><option value="wbs">wbs</option><option value="task">task</option></select>
  </form>`;
  const lists = {
    wbs: { targets: ['wbs-1', 'wbs-2'], requirements: ['access'] },
    task: { targets: ['task-2', 'task-3'], requirements: ['access', 'start', 'submit'] },
  };
  const emissions = [];
  const population = container => {
    const kind = container.querySelector('select[name="targetKind"]');
    const target = container.querySelector('select[name="targetId"]');
    const requirement = container.querySelector('select[name="requirement"]');
    const update = () => {
      const lists_ = lists[kind.value];
      target.innerHTML = lists_.targets.map(value => `<option value="${value}">${value}</option>`).join('');
      requirement.innerHTML = lists_.requirements.map(value => `<option value="${value}">${value}</option>`).join('');
    };
    // The panel's own handler, counted: the dependants are refilled once per
    // restore and never in a loop.
    kind.onchange = () => { emissions.push(kind.value); update(); };
    update();
  };

  const before = paint(form(lists.wbs));
  const painted = readDetailServerValues(before);
  const kindField = before.querySelector('select[name="targetKind"]');
  kindField.value = 'task';
  kindField.onchange = () => {
    const target = before.querySelector('select[name="targetId"]');
    const requirement = before.querySelector('select[name="requirement"]');
    target.innerHTML = lists.task.targets.map(value => `<option value="${value}">${value}</option>`).join('');
    requirement.innerHTML = lists.task.requirements.map(value => `<option value="${value}">${value}</option>`).join('');
  };
  kindField.onchange();
  before.querySelector('select[name="targetId"]').value = 'task-3';
  before.querySelector('select[name="requirement"]').value = 'start';
  const captured = captureDetailInput(before);

  const after = paint(form(lists.wbs));
  population(after);
  const restored = restoreDetailInput(after, captured, painted);
  assert.equal(after.querySelector('select[name="targetKind"]').value, 'task');
  assert.equal(after.querySelector('select[name="targetId"]').value, 'task-3');
  assert.equal(after.querySelector('select[name="requirement"]').value, 'start');
  // The driver emitted its change once, and only the driver drives anything.
  assert.deepEqual(emissions, ['task']);
  // The model reached a fixed point: a second restore finds nothing to apply and
  // emits nothing, so a repaint started by the restore cannot loop.
  emissions.length = 0;
  restoreDetailInput(after, captured, painted);
  assert.deepEqual(emissions, []);
  assert.equal(restored.values.get('execution-link@detail|targetKind#0'), 'wbs');
});

// C-13 UX03: the value the user chose may no longer exist in the data the server
// painted: the field keeps the server value, no option is added to make the old
// choice fit, and the restore still ends.
test('C-13 UX03: a captured value the new options no longer offer is not invented', () => {
  const documentRef = { activeElement: null, createElement: () => ({ dataset: {} }) };
  const paint = html => {
    const container = makeDetailContainer(documentRef);
    container.innerHTML = html;
    return container;
  };
  const form = ({ targets, requirements }) => `<form data-handover-form="execution-link">
    <select name="targetKind"><option value="wbs">wbs</option><option value="task">task</option></select>
    <select name="targetId">${targets.map(value => `<option value="${value}">${value}</option>`).join('')}</select>
    <select name="requirement">${requirements.map(value => `<option value="${value}">${value}</option>`).join('')}</select>
  </form>`;
  const before = paint(form({ targets: ['wbs-1'], requirements: ['access'] }));
  const painted = readDetailServerValues(before);
  const kindField = before.querySelector('select[name="targetKind"]');
  kindField.value = 'task';
  const target = before.querySelector('select[name="targetId"]');
  target.innerHTML = '<option value="task-2">task-2</option>';
  target.value = 'task-2';
  before.querySelector('select[name="requirement"]').innerHTML =
    ['access', 'start'].map(value => `<option value="${value}">${value}</option>`).join('');
  before.querySelector('select[name="requirement"]').value = 'start';
  const captured = captureDetailInput(before);

  // The server meanwhile dropped the chosen task: the list the panel paints no
  // longer offers it.
  const after = paint(form({ targets: ['wbs-1'], requirements: ['access'] }));
  const afterKind = after.querySelector('select[name="targetKind"]');
  const afterTarget = after.querySelector('select[name="targetId"]');
  const afterRequirement = after.querySelector('select[name="requirement"]');
  const emissions = [];
  afterKind.onchange = () => {
    emissions.push(afterKind.value);
    afterTarget.innerHTML = '<option value="task-3">task-3</option>';
    afterRequirement.innerHTML = ['access', 'start'].map(value => `<option value="${value}">${value}</option>`).join('');
  };
  const restored = restoreDetailInput(after, captured, painted);
  // The kind and the requirement the options still offer come back...
  assert.equal(afterKind.value, 'task');
  assert.equal(afterRequirement.value, 'start');
  // ...the task the server removed keeps the value the panel painted.
  assert.equal(afterTarget.value, 'task-3');
  assert.equal([...afterTarget.querySelectorAll('option')].map(option => option.value).join(','), 'task-3');
  assert.equal(restored.values.get('execution-link@detail|targetId#0'), 'wbs-1');
  // The restore ends: the driver was asked once, and the value that cannot be put
  // back is not retried in a loop.
  assert.deepEqual(emissions, ['task']);
});

/* ---------- API client contract ---------- */

test('C-13 UX01: the API client uses the documented execution routes', async () => {
  const calls = [];
  const api = createApi({ baseUrl: 'https://example.invalid', fetchImpl: async (url, options = {}) => {
    calls.push([url, options.method ?? 'GET', options.body && JSON.parse(options.body)]);
    return new Response('{}');
  } });
  await api.listHandoverExecutionLinks('site', 'dossier', { targetKind: 'task' });
  await api.createHandoverExecutionLink('site', 'dossier', {
    revisionId: 'revision', scopeKind: 'place', scopeRefId: 'place',
    targetKind: 'task', targetId: 'task', requirement: 'start',
  });
  await api.revokeHandoverExecutionLink('site', 'dossier', 'link', { reason: 'Synthetic.' });
  await api.handoverExecutionAccess('site', { targetKind: 'wbs', targetId: 'wbs' });
  assert.deepEqual(calls, [
    ['https://example.invalid/api/sites/site/handover/dossiers/dossier/execution-links?target_kind=task', 'GET', undefined],
    ['https://example.invalid/api/sites/site/handover/dossiers/dossier/execution-links', 'POST', {
      revisionId: 'revision', scopeKind: 'place', scopeRefId: 'place',
      targetKind: 'task', targetId: 'task', requirement: 'start',
    }],
    ['https://example.invalid/api/sites/site/handover/dossiers/dossier/execution-links/link/revoke', 'POST',
      { reason: 'Synthetic.' }],
    ['https://example.invalid/api/sites/site/handover/execution-access?target_kind=wbs&target_id=wbs&requirement=access', 'GET', undefined],
  ]);
});
