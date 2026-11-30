import test from 'node:test';
import assert from 'node:assert/strict';
import { messages } from '../app/i18n.mjs';
import { renderHandoverDetail, renderHandoverReleases } from '../app/handover-ui.mjs';

const revision1 = {
  id: 'revision-1', dossier_id: 'dossier-1', revision: 1, status: 'published', title: 'Issued handover',
  intended_use: 'Delivery documentation', excluded_place_ids: [], content_hash: 'a'.repeat(64), hash_valid: true,
  refs: [{ id: 'ref-1', ref_kind: 'place', ref_id: 'place-1', label: 'Synthetic pump room' }],
};
const revision2 = {
  ...revision1, id: 'revision-2', revision: 2, title: 'Successor handover', content_hash: 'b'.repeat(64), refs: [],
};
const dossier = { id: 'dossier-1', title: 'Synthetic handover', current_revision_id: revision2.id, revisions: [revision2, revision1] };

const restricted = {
  id: 'decision-1', site_id: 'site-1', dossier_id: 'dossier-1', revision_id: revision1.id, revision_number: 1,
  revision_content_hash: revision1.content_hash, outcome: 'released_with_restrictions',
  conditions: 'Delivery allowed only with supervision.', measures: 'Daily punch-list check by the site manager.',
  scope: [{ kind: 'place', id: 'place-1' }],
  users: [{ role: 'verifier' }, { userId: 'user-2' }],
  validity: { until: '2030-12-31' },
  residual_actions: [{ action: 'Close the punch list', responsibleUserId: 'user-owner' }],
  decided_by_id: 'user-owner', decided_at: '2030-02-01T11:00:00.000Z', created_at: '2030-02-01T11:00:00.000Z',
};
const onCurrentRevision = {
  ...restricted, id: 'decision-2', revision_id: revision2.id, revision_number: 2,
  revision_content_hash: revision2.content_hash, outcome: 'released_for_defined_use',
  conditions: null, measures: null, scope: [], users: [], validity: null, residual_actions: [],
};

const t = language => key => messages[language][key] || key;

// F1: a restricted release must expose the whole package, not only the outcome.
for (const language of ['it', 'en']) {
  test(`handover release decisions ${language} show conditions, measures, perimeter, users, validity and owners`, () => {
    const html = renderHandoverReleases({ releases: { decisions: [restricted] }, canWrite: false,
      revision: revision1, currentRevisionId: revision1.id, t: t(language) });
    assert.ok(html.includes(messages[language].releaseOutcomeRestricted));
    assert.match(html, /Delivery allowed only with supervision\./);
    assert.match(html, /Daily punch-list check by the site manager\./);
    assert.match(html, /Synthetic pump room/);
    assert.ok(html.includes(messages[language].releaseMeasures));
    assert.ok(html.includes(messages[language].releaseScope));
    assert.ok(html.includes(messages[language].releaseUsers));
    assert.ok(html.includes(messages[language].releaseResidualActions));
    assert.ok(html.includes(messages[language].releaseResponsible));
    assert.ok(html.includes(messages[language].responsibleRole_verifier));
    assert.match(html, /user-2/);
    assert.match(html, /Close the punch list/);
    assert.match(html, /user-owner/);
    assert.match(html, /2030-12-31/);
    assert.doesNotMatch(html, /data-handover-form="release-decision"/);
  });
}

// F2: the outcome belongs to a revision, not to the dossier as a whole.
test('release decisions name the linked revision and mark current and historical ones', () => {
  const html = renderHandoverReleases({ releases: { decisions: [restricted, onCurrentRevision] }, canWrite: false,
    revision: revision2, currentRevisionId: revision2.id, t: t('en') });
  const items = html.split('<li data-release-id=').slice(1);
  assert.equal(items.length, 2);
  const historical = items.find(item => item.includes('data-release-revision="revision-1"'));
  const current = items.find(item => item.includes('data-release-revision="revision-2"'));
  assert.match(historical, /data-release-revision-badge="historical"/);
  assert.match(historical, /data-release-selected="false"/);
  assert.ok(historical.includes(messages.en.releaseHistoricalRevision));
  assert.match(historical, /Revision 1/);
  assert.match(current, /data-release-revision-badge="current"/);
  assert.match(current, /data-release-selected="true"/);
  assert.ok(current.includes(messages.en.releaseCurrentRevision));
  assert.match(current, /Revision 2/);
  // A new revision without its own decision never borrows the previous outcome.
  assert.ok(html.includes(messages.en.releaseOutcomeRestricted));
  assert.ok(html.includes(messages.en.releaseOutcomeDefinedUse));
});

test('viewing a historical revision keeps its decision selected while the badge stays historical', () => {
  const html = renderHandoverReleases({ releases: { decisions: [restricted] }, canWrite: false,
    revision: revision1, currentRevisionId: revision2.id, t: t('it') });
  assert.match(html, /data-release-revision-badge="historical"/);
  assert.match(html, /data-release-selected="true"/);
  assert.match(html, /Synthetic pump room/);
});

test('a decision on another revision shows its areas by identifier instead of a borrowed label', () => {
  const html = renderHandoverReleases({ releases: { decisions: [restricted] }, canWrite: false,
    revision: revision2, currentRevisionId: revision2.id, t: t('en') });
  assert.match(html, /place-1/);
  assert.doesNotMatch(html, /Synthetic pump room/);
});

test('the decision form appears only for a published revision and a writer role', () => {
  const published = renderHandoverReleases({ releases: { decisions: [] }, canWrite: true,
    revision: revision2, currentRevisionId: revision2.id, t: t('it') });
  assert.match(published, /data-handover-form="release-decision"/);
  assert.ok(published.includes(messages.it.releaseNone));
  const draft = renderHandoverReleases({ releases: { decisions: [] }, canWrite: true,
    revision: { ...revision2, status: 'draft' }, currentRevisionId: revision2.id, t: t('it') });
  assert.doesNotMatch(draft, /data-handover-form="release-decision"/);
  const readOnly = renderHandoverReleases({ releases: { decisions: [] }, canWrite: false,
    revision: revision2, currentRevisionId: revision2.id, t: t('it') });
  assert.doesNotMatch(readOnly, /data-handover-form="release-decision"/);
  assert.equal(renderHandoverReleases({ releases: null, t: t('it') }), '');
});

test('the dossier detail renders the release history with the selected revision', () => {
  const html = renderHandoverDetail({ dossier, selectedRevision: revision2, canWrite: false,
    releases: { decisions: [restricted] }, t: t('en') });
  assert.match(html, /data-handover-releases/);
  assert.match(html, /data-release-revision="revision-1"/);
  assert.ok(html.includes(messages.en.releaseHistoricalRevision));
  assert.doesNotMatch(renderHandoverDetail({ dossier, selectedRevision: revision2, canWrite: false, t: t('en') }),
    /data-handover-releases/);
});
