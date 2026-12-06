import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

import { messages } from '../app/i18n.mjs';
import { createApi } from '../app/api.mjs';
import {
  canDeclare, canReconcile, declarationSection, declarationStateKey, declareRoles, reconcileRoles, formatPercent,
  progressStatusBadge, progressStatusBadgeMarkup, progressStatusListMarkup, progressStatusSummaryMarkup, statusSummary,
  REJECT_NOTE_MIN,
} from '../app/progress-declarations-ui.mjs';

const appSource = await readFile(new URL('../app/app.mjs', import.meta.url), 'utf8');

// The view passes the real translator and escaper; the module itself stays DOM-free.
const t = key => messages.it[key] ?? key;
const esc = value => String(value ?? '').replace(/[&<>"']/g,
  character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);
const row = { id: 'item-1' };
const context = (role, extra = {}) => ({ role, userId: 'user-1', offline: false, t, esc, language: 'it', ...extra });
const declaration = (extra = {}) => ({
  id: 'decl-1', siteProgressItemId: 'item-1', declaredPercent: 40, declaredBy: 'user-2',
  declaredAt: '2026-01-15T08:00:00.000Z', note: 'Synthetic note', state: 'declared',
  verifiedPercent: null, verifiedBy: null, verifiedAt: null, version: 1,
  declaredByName: 'Synthetic Supervisor', verifiedByName: null, ...extra,
});

test('the role matrix matches the server: only the listed roles write', () => {
  const declarationRole = declaration();
  for (const role of declareRoles) {
    assert.equal(canDeclare(role), true, role);
    // Declaring never implies reconciling.
    assert.equal(canReconcile(role, declarationRole, 'user-1'), reconcileRoles.includes(role), role);
  }
  for (const role of ['viewer', 'worker', 'demo_user', undefined, '']) {
    assert.equal(canDeclare(role), false, String(role));
    assert.equal(canReconcile(role, declarationRole, 'user-1'), false, String(role));
  }
  for (const role of reconcileRoles) assert.equal(canReconcile(role, declarationRole, 'user-1'), true, role);
});

test('offline forbids declaring and the section renders no form', () => {
  for (const role of declareRoles) assert.equal(canDeclare(role, true), false, role);
  for (const declarations of [[], [declaration()]]) {
    const html = declarationSection(row, declarations, context('owner', { offline: true }));
    assert.equal(/<form[\s>]/.test(html), false);
    assert.match(html, new RegExp(t('progressDeclarationOffline').slice(0, 20).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  }
});

test('the author never gets a reconcile form, owners included', () => {
  const own = declaration({ declaredBy: 'user-1' });
  assert.equal(canReconcile('owner', own, 'user-1'), false);
  const html = declarationSection(row, [own], context('owner'));
  assert.match(html, /id="progress-declaration-form"/);
  assert.equal(html.includes('progress-declaration-reconcile-form'), false);
  assert.match(html, new RegExp(t('progressDeclarationOwnNote').slice(0, 20).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
});

test('a detached declaration is never reconcilable and offers no form', () => {
  const detached = declaration({ siteProgressItemId: null, declaredBy: 'user-2' });
  assert.equal(canReconcile('owner', detached, 'user-1'), false);
  const html = declarationSection(row, [detached], context('owner'));
  assert.equal(/<form[\s>]/.test(html), false);
  assert.match(html, /voce di avanzamento non esiste/i);
  assert.match(html, /In attesa di verifica/);
});

test('declared and verified are distinct facts with both names and percentages', () => {
  const verified = declaration({
    state: 'verified', declaredPercent: 60, verifiedPercent: 55,
    verifiedBy: 'user-3', verifiedAt: '2026-01-16T09:30:00.000Z', verifiedByName: 'Synthetic Verifier', version: 2,
  });
  const html = declarationSection(row, [verified], context('viewer'));
  assert.match(html, /60%/);
  assert.match(html, /55%/);
  assert.match(html, /Synthetic Supervisor/);
  assert.match(html, /Synthetic Verifier/);
  assert.match(html, /Verificato|Verified/);
  // A viewer reads but never writes.
  assert.equal(/<form[\s>]/.test(html), false);
});

test('a rejection reads its verifier and reason from the append-only history', () => {
  // The server clears verified_by/verified_at on rejection: the actor and the
  // reason live only in the event row.
  const rejected = declaration({
    state: 'rejected', note: 'Original supervisor note',
    verifiedBy: null, verifiedAt: null, verifiedByName: null, version: 2,
  });
  const events = [{ event: 'declared', version: 1, at: '2026-01-15T08:00:00.000Z', note: null, actorName: 'Synthetic Supervisor' },
    { event: 'rejected', version: 2, at: '2026-01-16T09:30:00.000Z', note: 'Redo the measurement please', actorName: 'Synthetic Verifier' }];
  const html = declarationSection(row, [rejected], context('viewer', { events }));
  assert.match(html, /Redo the measurement please/);
  assert.match(html, /Synthetic Verifier/);
  assert.match(html, /Respinto|Rejected/);
  assert.match(html, /Motivo del rifiuto|Rejection reason/);
  assert.match(html, /Original supervisor note/);
});

test('hostile names and notes are escaped, never rendered as markup', () => {
  const hostile = declaration({
    note: '<img src=x onerror="alert(1)">',
    declaredByName: '<img onerror=alert(1)>',
    state: 'rejected', verifiedByName: null, verifiedAt: null, verifiedBy: null, version: 2,
  });
  const events = [{ event: 'rejected', version: 2, at: '2026-01-16T09:30:00.000Z',
    note: '"><script>alert(2)</script>', actorName: '"><script>alert(1)</script>' }];
  const html = declarationSection(row, [hostile], context('viewer', { events }));
  assert.equal(html.includes('<img'), false);
  assert.equal(html.includes('<script'), false);
  assert.match(html, /&lt;img/);
});

test('percentage inputs accept the fractional values the server accepts', () => {
  const existing = declaration({ declaredPercent: 42.5 });
  const html = declarationSection(row, [existing], context('owner'));
  assert.equal(html.includes('step="1"'), false);
  assert.equal((html.match(/step="any"/g) || []).length, 2);
  assert.match(html, /value="42.5"/);
});

test('the version the caller read travels in both forms', () => {
  const existing = declaration({ version: 3 });
  const html = declarationSection(row, [existing], context('owner'));
  assert.match(html, /id="progress-declaration-form"/);
  assert.match(html, /name="version" value="3"/);
  const reconcileForm = html.slice(html.indexOf('progress-declaration-reconcile-form'));
  assert.match(reconcileForm, /name="version" value="3"/);
  // A first declaration has nothing to name.
  const empty = declarationSection(row, [], context('owner'));
  assert.equal(empty.includes('name="version"'), false);
});

test('helpers keep the contract small and honest', () => {
  assert.equal(declarationStateKey('declared'), 'progressDeclarationStateDeclared');
  assert.equal(declarationStateKey('verified'), 'progressDeclarationStateVerified');
  assert.equal(declarationStateKey('rejected'), 'progressDeclarationStateRejected');
  assert.equal(declarationStateKey('unknown'), 'progressDeclarationStateUnknown');
  assert.equal(formatPercent(40), '40%');
  assert.equal(formatPercent(0), '0%');
  assert.equal(formatPercent(null), '—');
  assert.equal(REJECT_NOTE_MIN, 3);
  // Both languages carry every key this module can ask for.
  const keys = [
    'progressDeclarationTitle', 'progressDeclarationNone', 'progressDeclarationUnavailable',
    'progressDeclarationOffline', 'progressDeclarationDeclaredLine', 'progressDeclarationVerifiedLine',
    'progressDeclarationRejectedLine', 'progressDeclarationNote', 'progressDeclarationDeclare',
    'progressDeclarationRedeclare', 'progressDeclarationPercent', 'progressDeclarationPercentHint',
    'progressDeclarationNoteField', 'progressDeclarationSubmit', 'progressDeclarationOwnNote',
    'progressDeclarationReconcile', 'progressDeclarationDecision', 'progressDeclarationVerify',
    'progressDeclarationReject', 'progressDeclarationVerifiedPercent', 'progressDeclarationReconcileNote',
    'progressDeclarationReconcileHint', 'progressDeclarationSubmitReconciliation',
    'progressDeclarationNoteTooShort', 'progressDeclarationStateDeclared', 'progressDeclarationStateVerified',
    'progressDeclarationStateRejected', 'progressDeclarationStateUnknown', 'progressDeclarationItemRetired',
    'progressDeclarationConflict', 'progressDeclarationOutsidePerimeter', 'progressDeclarationSelfVerify',
    'progressDeclarationNotFound',
  ];
  for (const language of ['it', 'en']) {
    for (const key of keys) assert.equal(typeof messages[language][key], 'string', `${language}:${key}`);
  }
});

const statusRow = (id, extra = {}) => ({
  site_progress_item_id: id, state: 'declared', stagnating: false, stagnation_days: 14, ...extra,
});

test('statusSummary counts every state and stagnation separately', () => {
  const summary = statusSummary([
    statusRow('u', { state: 'undeclared' }),
    statusRow('d', { state: 'declared' }),
    statusRow('v', { state: 'verified' }),
    statusRow('r', { state: 'rejected' }),
    statusRow('s', { state: 'declared', stagnating: true }),
  ]);
  assert.deepEqual(summary, { total: 5, undeclared: 1, declared: 2, verified: 1, rejected: 1, stagnating: 1 });
  // A missing read is not a list of undeclared items.
  assert.deepEqual(statusSummary(null), { total: 0, undeclared: 0, declared: 0, verified: 0, rejected: 0, stagnating: 0 });
  assert.deepEqual(statusSummary('not-a-list'), { total: 0, undeclared: 0, declared: 0, verified: 0, rejected: 0, stagnating: 0 });
});

test('progressStatusBadge precedence: verified, then stagnation, then the state', () => {
  assert.deepEqual(progressStatusBadge(statusRow('a', { state: 'verified', stagnating: true })),
    { key: 'progressStatusVerified', tone: 'ok' });
  assert.deepEqual(progressStatusBadge(statusRow('b', { state: 'declared', stagnating: true })),
    { key: 'progressStatusStagnating', tone: 'attention' });
  assert.deepEqual(progressStatusBadge(statusRow('c', { state: 'rejected', stagnating: true })),
    { key: 'progressStatusStagnating', tone: 'attention' });
  assert.deepEqual(progressStatusBadge(statusRow('d', { state: 'rejected' })),
    { key: 'progressStatusRejected', tone: 'attention' });
  assert.deepEqual(progressStatusBadge(statusRow('e', { state: 'declared' })),
    { key: 'progressStatusDeclared', tone: 'pending' });
  assert.deepEqual(progressStatusBadge(statusRow('f', { state: 'undeclared' })),
    { key: 'progressStatusUndeclared', tone: 'neutral' });
  assert.deepEqual(progressStatusBadge({}), { key: 'progressStatusUndeclared', tone: 'neutral' });
});

test('the list markup has one badge per row and a compact summary line', () => {
  const rows = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];
  const status = [
    statusRow('a', { state: 'declared' }),
    statusRow('b', { state: 'verified' }),
    statusRow('c', { state: 'declared', stagnating: true, stagnation_days: 14 }),
  ];
  const markup = progressStatusListMarkup(rows, status, { t });
  assert.equal(markup.badges.length, rows.length);
  assert.match(markup.badges[0], /Dichiarata/);
  assert.match(markup.badges[1], /Verificata/);
  assert.match(markup.badges[2], /Ferma/);
  assert.match(markup.summary, /3 voci/);
  assert.match(markup.summary, /2 dichiarate/);
  assert.match(markup.summary, /1 verificate/);
  assert.match(markup.summary, /1 ferme da 14\+ giorni/);
  // The summary follows the visible rows, not the whole site.
  const filtered = progressStatusListMarkup([{ id: 'b' }], status, { t });
  assert.equal(filtered.badges.length, 1);
  assert.match(filtered.summary, /1 voci/);
  assert.match(filtered.summary, /1 verificate/);
});

test('a failed status read renders no badge and no summary, and never throws', () => {
  const rows = [{ id: 'a' }, { id: 'b' }];
  for (const failed of [null, undefined, 'not-a-list']) {
    let markup;
    assert.doesNotThrow(() => { markup = progressStatusListMarkup(rows, failed, { t }); });
    assert.deepEqual(markup, { summary: '', badges: [] });
  }
  assert.equal(progressStatusBadgeMarkup(undefined, { t }), '');
  assert.equal(progressStatusSummaryMarkup(null, { t }), '');
});

test('offline reads no status and renders neither badges nor summary', () => {
  const rows = [{ id: 'a' }];
  const status = [statusRow('a', { state: 'declared' })];
  assert.deepEqual(progressStatusListMarkup(rows, status, { t, offline: true }), { summary: '', badges: [] });
  assert.equal(progressStatusBadgeMarkup(status[0], { t, offline: true }), '');
  assert.equal(progressStatusSummaryMarkup(status, { t, offline: true }), '');
  // The view returns before loading resources, so offline never calls the API.
  const offlineGuard = appSource.indexOf('if (offline || !navigator.onLine) {');
  const resourceLoad = appSource.indexOf('const resources = resourceNames.map');
  assert.ok(offlineGuard >= 0 && resourceLoad > offlineGuard);
  assert.match(appSource, /progressStatus: \(\) => freshApi\.listProgressStatus\(selected\)/);
});

test('every status key exists in both languages and they really differ', () => {
  const keys = [
    'progressStatusUndeclared', 'progressStatusDeclared', 'progressStatusVerified',
    'progressStatusRejected', 'progressStatusStagnating', 'progressStatusIndependentRequired',
    'progressStatusSummaryItems', 'progressStatusSummaryDeclared', 'progressStatusSummaryVerified',
    'progressStatusSummaryStagnating',
  ];
  for (const key of keys) {
    assert.equal(typeof messages.it[key], 'string', `it:${key}`);
    assert.equal(typeof messages.en[key], 'string', `en:${key}`);
    assert.notEqual(messages.it[key], messages.en[key], key);
  }
});

test('an incomplete status coverage is labelled instead of counted as a total', () => {
  const shown = [{ id: 'item-1' }, { id: 'item-2' }];
  const partial = [{ site_progress_item_id: shown[0].id, state: 'declared', stagnation_days: 14, stagnating: false }];
  const markup = progressStatusListMarkup(shown, partial, { t });
  assert.match(markup.summary, /1 di 2|1 of 2/);
  assert.equal(markup.summary.includes(t('progressStatusSummaryVerified')), false);
  assert.equal(markup.badges.length, 2);
  assert.match(markup.badges[0], /progress-status-badge/);
  assert.equal(markup.badges[1], '');

  const complete = progressStatusListMarkup(shown, [
    ...partial,
    { site_progress_item_id: shown[1].id, state: 'verified', stagnation_days: 14, stagnating: false },
  ], { t });
  assert.match(complete.summary, /2 voci|2 items/);
  assert.equal(complete.summary.includes('di 2 voci visibili'), false);
});

test('the detail header asks for an independent verification only when one is due', () => {
  const label = t('progressStatusIndependentRequired');
  for (const state of ['declared', 'rejected']) {
    const html = declarationSection(row, [declaration({ state })], context('viewer'));
    assert.match(html, new RegExp(label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')), state);
  }
  const verified = declarationSection(row, [declaration({ state: 'verified', verifiedPercent: 40, verifiedBy: 'user-3', verifiedByName: 'Synthetic Verifier' })], context('viewer'));
  assert.equal(verified.includes(label), false);
});

test('the client reads the status endpoint with the site filter and maps the rows', async () => {
  const calls = [];
  const api = createApi({ baseUrl: 'https://api.example.invalid', fetchImpl: async (url, options) => {
    calls.push({ url, options });
    return { ok: true, status: 200, headers: new Map(), json: async () => [
      { site_progress_item_id: 'item-1', state: 'declared', stagnation_days: 14, stagnating: false },
    ] };
  } });
  const rows = await api.listProgressStatus('site-1');
  assert.equal(calls.length, 1);
  assert.match(calls[0].url, /\/api\/site-progress\/status\?site_id=site-1$/);
  assert.equal(calls[0].options.credentials, 'include');
  assert.deepEqual(rows, [{ siteProgressItemId: 'item-1', state: 'declared', stagnationDays: 14, stagnating: false }]);
});

test('a failed status read is passed as null, not as an empty coverage', () => {
  const start = appSource.indexOf('function renderProgress()');
  const end = appSource.indexOf('\nfunction ', start + 10);
  const body = appSource.slice(start, end > start ? end : undefined);
  assert.match(body, /progressStatusListMarkup\(rows, coreDataOrNull\('progressStatus'\)/);
});

test('a successful declaration repaints the list after invalidating the status cache', () => {
  const start = appSource.indexOf('async function submitProgressDeclaration(');
  const end = appSource.indexOf('\nfunction showDeclarationMessage', start);
  assert.ok(start >= 0 && end > start, 'submit function');
  const body = appSource.slice(start, end);
  const invalidate = body.indexOf("delete('progressStatus')");
  const repaint = body.indexOf('\n  render();', invalidate);
  assert.ok(invalidate >= 0, 'status cache invalidated');
  assert.ok(repaint > invalidate, 'list repainted after invalidation');
});
