import test from 'node:test';
import assert from 'node:assert/strict';

import { messages } from '../app/i18n.mjs';
import {
  canDeclare, canReconcile, declarationSection, declarationStateKey, declareRoles, reconcileRoles, formatPercent,
  REJECT_NOTE_MIN,
} from '../app/progress-declarations-ui.mjs';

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
