import test from 'node:test';
import assert from 'node:assert/strict';
import { STATUSES, sitePayload, taskPayload, diaryPayload, transitionPayload, allowedTransitions, transitionRequirements, counts, taskVerificationOutcome, today, validDate, csvCell, NAV_HUBS, navHubs, hubForView, visibleModules, deviationLinkLabel, shortReference, DEVIATION_LINK_TYPE_KEYS } from '../app/domain.mjs';

const input = { siteId: 'site-example', title: 'Example task', area: 'Area 1', company: 'Example company', assignee: 'Example executor', reviewer: 'Example verifier', priority: 'normal', due: '2026-01-01' };

test('form payloads map only supported fields and preserve optional dates as null', () => {
  assert.deepEqual(sitePayload({ code: ' EX-01 ', name: 'Example', start: '', end: null }), { code: 'EX-01', name: 'Example', location: '', start_date: null, end_date: null });
  assert.deepEqual(taskPayload({ ...input, description: 'Ignored', criteria: 'Ignored' }), { siteId: input.siteId, title: input.title, area: input.area, company: input.company, executor: input.assignee, verifier: input.reviewer, priority: 'normal', due_date: input.due });
  assert.equal(taskPayload({ ...input, due: null }).due_date, null);
});
test('site and task validation respects API requirements with free-text people', () => {
  assert.throws(() => sitePayload({ code: 'X', name: 'Example', start: '2026-11-05', end: '2026-11-01' }), /dateOrder/);
  assert.throws(() => taskPayload({ ...input, reviewer: ' Example executor ' }), /separatePeople/);
  assert.throws(() => taskPayload({ ...input, assignee: ' ' }), /invalidData/);
  assert.equal(taskPayload({ ...input, company: '', priority: 'custom' }).priority, 'custom');
});
test('transitions match the backend map for every status without mutating helpers', () => {
  const expected = { todo: ['in_progress', 'blocked'], in_progress: ['to_verify', 'blocked'], to_verify: ['closed', 'in_progress', 'blocked'], closed: ['in_progress'], blocked: [] };
  assert.deepEqual(STATUSES, Object.keys(expected));
  for (const status of STATUSES) {
    assert.deepEqual(allowedTransitions({ status }), expected[status]);
    for (const to of STATUSES) {
      const task = { status, reviewer: input.reviewer };
      const payload = { to, actor: input.reviewer, note: 'Checked', reason: 'Example reason' };
      if (expected[status].includes(to)) assert.deepEqual(transitionPayload(task, payload), payload);
      else assert.throws(() => transitionPayload(task, payload), /actionDenied/);
    }
  }
  allowedTransitions({ status: 'todo' }).push('closed');
  assert.deepEqual(allowedTransitions({ status: 'todo' }), expected.todo);
});
test('blocked tasks can resume only their previous status without a new note or reason', () => {
  for (const blocked_from of ['todo', 'in_progress', 'to_verify']) {
    const task = { status: 'blocked', blocked_from };
    assert.deepEqual(allowedTransitions(task), [blocked_from]);
    assert.deepEqual(transitionRequirements(task, blocked_from), { note: false, reason: false });
    assert.equal(transitionPayload(task, { to: blocked_from, actor: 'Synthetic editor' }).to, blocked_from);
    assert.throws(() => transitionPayload(task, { to: 'closed', actor: 'Synthetic editor' }), /actionDenied/);
  }
  for (const blocked_from of [null, 'closed', 'blocked', 'unknown']) {
    assert.deepEqual(allowedTransitions({ status: 'blocked', blocked_from }), []);
  }
});

test('transitions require note and reason; the server authorizes the session identity', () => {
  const task = { status: 'in_progress', reviewer: input.reviewer };
  assert.deepEqual(transitionRequirements(task, 'to_verify'), { note: true, reason: false });
  assert.throws(() => transitionPayload(task, { to: 'to_verify', actor: 'Any person' }), /noteRequired/);
  assert.throws(() => transitionPayload(task, { to: 'blocked', actor: 'Any person', note: 'A note' }), /reasonRequired/);
  assert.throws(() => transitionPayload({ ...task, status: 'to_verify' }, { to: 'in_progress', actor: 'Any person', note: '  ' }), /noteRequired/);
  assert.throws(() => transitionPayload({ ...task, status: 'closed' }, { to: 'in_progress', actor: 'Any person' }), /reasonRequired/);
  assert.equal(transitionPayload({ ...task, status: 'to_verify' }, { to: 'closed', actor: 'Other person', note: 'Checked' }).to, 'closed');
  assert.equal(transitionPayload(task, { to: 'to_verify', actor: 'Any person', note: 'Done' }).actor, 'Any person');
});
test('diary maps explicit operational day and shift without unsupported author or task link', () => {
  assert.deepEqual(diaryPayload({ siteId: 'site-example', date: '2026-01-01', shift: 'night', plan: ' Plan ', actual: 'Actual', blockers: 'Delay', next: 'Next', author: 'Ignored', taskId: 'ignored' }), { siteId: 'site-example', operational_date: '2026-01-01', shift: 'night', plan: 'Plan', actual: 'Actual', impediments: 'Delay', next_step: 'Next' });
  assert.throws(() => diaryPayload({ siteId: 'site-example', date: '2026-01-01', shift: 'other' }), /invalidData/);
  assert.throws(() => diaryPayload({ siteId: 'site-example', date: '', shift: 'day' }), /invalidData/);
});
test('review items remain overdue and are not counted as closed', () => {
  assert.deepEqual(counts([{ status: 'to_verify', due: '2026-01-01' }], '2026-01-02'), { execution: 0, review: 1, closed: 0, overdue: 1, blocked: 0 });
  assert.deepEqual(counts([{ status: 'closed', due: '2026-01-01' }, { status: 'blocked', due: null }], '2026-01-02'), { execution: 1, review: 0, closed: 1, overdue: 0, blocked: 1 });
});
test('CSV neutralizes formulas including leading whitespace and quotes correctly', () => {
  assert.equal(csvCell('=1+1'), '"\'=1+1"');
  assert.equal(csvCell(' \t@SUM(A1)'), '"\' \t@SUM(A1)"');
  assert.equal(csvCell('plain "text"'), '"plain ""text"""');
  assert.equal(csvCell('a,b\nnext'), '"a,b\nnext"');
  assert.equal(csvCell(null), '""');
});
test('local dates reject impossible days and retain local calendar semantics', () => {
  assert.equal(validDate('2026-02-30'), false);
  assert.equal(validDate('2024-02-29'), true);
  assert.equal(validDate('2026-13-01'), false);
  assert.equal(today(new Date(2026, 0, 2, 0, 5)), '2026-01-02');
});

test('operational verification classifies historical closure, waiver, verified closure and reopen', () => {
  assert.equal(taskVerificationOutcome({ status: 'closed' }), 'legacy');
  assert.equal(taskVerificationOutcome({ status: 'closed', closed_with_waiver: true }), 'waived');
  assert.equal(taskVerificationOutcome({ status: 'closed', verified_at: '2026-01-01T10:00:00Z' }), 'verified');
  assert.equal(taskVerificationOutcome({ status: 'in_progress', acceptance_state: 'accepted' }), 'pending');
});

test('NAV_HUBS integrity: five hubs, no duplicates, D4 views and the excluded capability excluded', () => {
  assert.deepEqual(NAV_HUBS.map(hub => hub.id), ['regia', 'execution', 'assurance', 'logistics', 'governance']);
  const items = NAV_HUBS.flatMap(hub => hub.items);
  assert.equal(items.length, 27);
  assert.equal(new Set(items).size, 27);
  // S5: the excluded hse view has no hub entry in any grant state.
  assert.ok(!items.includes('hse'), 'hse');
  assert.ok(NAV_HUBS.every(hub => hub.items.length >= 1
    && hub.items.length <= (hub.id === 'assurance' ? 7 : 6)));
  for (const outOfHub of ['sites', 'reporting', 'report']) assert.ok(!items.includes(outOfHub), outOfHub);
  for (const hub of NAV_HUBS) for (const item of hub.items) assert.equal(hubForView(item).id, hub.id);
  for (const outOfHub of ['sites', 'reporting', 'settings', 'unknown']) assert.equal(hubForView(outOfHub), null);
});

test('navHubs keeps the fixed order, filters grants, omits emptied hubs and does not mutate the frozen model', () => {
  const full = { quality: true, documents: true, logistics: true, workforce_presence: true, registry: true };
  assert.deepEqual(navHubs(full).map(hub => [hub.id, hub.items]), [
    ['regia', ['today', 'exceptions', 'overview', 'lookahead']],
    ['execution', ['tasks', 'diary', 'progress', 'deviations', 'bookings', 'wbs']],
    ['assurance', ['itp', 'wirs', 'quality', 'punch', 'handover', 'areas', 'certifications']],
    ['logistics', ['logistics', 'places', 'assets', 'tools']],
    ['governance', ['documents', 'correspondence', 'client_messages', 'impacts', 'workforce_presence', 'registry']],
  ]);
  // No grants: strict modules (and their aliased registers) stay hidden;
  // exceptions has no module of its own (S4-I1) and stays visible, and the
  // documents view is Core consultation (S4-I2) while correspondence stays
  // behind the strict documents grant.
  assert.deepEqual(navHubs().flatMap(hub => hub.items),
    ['today', 'exceptions', 'overview', 'lookahead', 'tasks', 'diary', 'progress', 'deviations', 'bookings', 'wbs',
      'handover', 'areas', 'certifications', 'places', 'assets', 'tools', 'documents', 'client_messages', 'impacts']);
  // Denying every grantable view of a hub removes the hub, not just its views;
  // governance keeps the unconditional documents consultation view (S4-I2).
  assert.deepEqual(navHubs({ client_messages: false, impacts: false }).map(hub => hub.id),
    ['regia', 'execution', 'assurance', 'logistics', 'governance']);
  assert.deepEqual(navHubs({ client_messages: false, impacts: false }).find(hub => hub.id === 'governance').items,
    ['documents']);
  const before = structuredClone(NAV_HUBS.map(hub => [...hub.items]));
  navHubs().forEach(hub => hub.items.push('synthetic'));
  assert.deepEqual(NAV_HUBS.map(hub => [...hub.items]), before);
  // visibleModules keeps its contract: anchors always, strict only on explicit grant,
  // everything else only on explicit denial.
  assert.deepEqual(visibleModules(['sites', 'overview', 'today', 'places', 'assets', 'handover', 'areas'], {}),
    ['sites', 'overview', 'today', 'places', 'assets', 'handover', 'areas']);
  // S4-I2: documents (the view) is unconditional; correspondence is not.
  assert.deepEqual(visibleModules(['quality', 'wirs', 'itp', 'punch', 'documents', 'correspondence'], {}), ['documents']);
  assert.deepEqual(visibleModules(['correspondence'], {}), []);
  assert.deepEqual(visibleModules(['correspondence'], { documents: 1 }), ['correspondence']);
  // Lookahead follows the tasks module grant.
  assert.deepEqual(visibleModules(['lookahead'], { tasks: true }), ['lookahead']);
  assert.deepEqual(visibleModules(['lookahead'], { tasks: false }), []);
  // S4-I1: the exceptions dashboard is an ungated aggregate view (no alias,
  // no module of its own); the server gates each rule section per capability.
  assert.deepEqual(visibleModules(['exceptions'], { quality: true }), ['exceptions']);
  assert.deepEqual(visibleModules(['exceptions'], { quality: false }), ['exceptions']);
  assert.deepEqual(visibleModules(['exceptions'], {}), ['exceptions']);
  assert.deepEqual(visibleModules(['quality', 'wirs', 'itp', 'punch', 'documents', 'correspondence'], { quality: true, documents: 1 }),
    ['quality', 'wirs', 'itp', 'punch', 'documents', 'correspondence']);
  assert.deepEqual(visibleModules(['itp'], { quality: 1 }), ['itp']);
  assert.deepEqual(visibleModules(['itp'], { quality: false }), []);
  assert.deepEqual(visibleModules(['punch'], { quality: true }), ['punch']);
  assert.deepEqual(visibleModules(['punch'], { quality: 0 }), []);
  assert.deepEqual(visibleModules(['tasks', 'diary'], { tasks: false }), ['diary']);
});

test('a deviation reference is labelled by the linked record, never by its full identifier', () => {
  const uuid = '11111111-1111-4111-8111-111111111111';
  const t = key => key;
  const data = {
    t,
    tasks: [{ id: 'task-1', title: 'Synthetic task', wbsCode: 'WBS-01' }],
    progressItems: [{ id: 'progress-1', description: 'Synthetic activity', wbs_code: 'WBS-02' }],
    diary: [{ id: 'diary-1', date: '2026-01-05' }],
  };

  const task = deviationLinkLabel({ entityType: 'task', entityId: 'task-1' }, data);
  assert.deepEqual(task, {
    entityType: 'task', entityId: 'task-1', typeLabel: 'tasks', resolved: true,
    label: 'Synthetic task · WBS-01',
  });
  const item = deviationLinkLabel({ entity_type: 'site_progress_item', entity_id: 'progress-1' }, data);
  assert.equal(item.typeLabel, 'coreProgressItem');
  assert.equal(item.label, 'Synthetic activity · WBS-02');
  assert.equal(item.resolved, true);
  // A diary entry has neither title nor code: its day identifies it.
  const entry = deviationLinkLabel({ entityType: 'diary', entityId: 'diary-1' }, data);
  assert.equal(entry.typeLabel, 'diary');
  assert.equal(entry.label, '2026-01-05');
  assert.equal(entry.resolved, true);

  // An unresolved link keeps the type label and a short reference.
  for (const [entityType, typeLabel] of [['task', 'tasks'], ['site_progress_item', 'coreProgressItem'],
    ['diary', 'diary'], ['impact', 'coreReference']]) {
    const unresolved = deviationLinkLabel({ entityType, entityId: uuid }, data);
    assert.equal(unresolved.typeLabel, typeLabel);
    assert.equal(unresolved.resolved, false);
    assert.equal(unresolved.label, '11111111…1111');
    assert.equal(unresolved.label.includes(uuid), false, entityType);
    // The full value stays available for the data-* attributes of the row.
    assert.equal(unresolved.entityId, uuid);
  }
  // A missing link is labelled without inventing a reference.
  assert.equal(deviationLinkLabel(null, data).label, '');
  assert.equal(deviationLinkLabel({ entityType: 'task', entityId: 'task-9' }).label, 'task-9');
  assert.equal(shortReference(uuid), '11111111…1111');
  assert.equal(shortReference('short-id'), 'short-id');
  assert.equal(shortReference(null), '');
  assert.deepEqual({ ...DEVIATION_LINK_TYPE_KEYS }, { site_progress_item: 'coreProgressItem', task: 'tasks', diary: 'diary' });
});
