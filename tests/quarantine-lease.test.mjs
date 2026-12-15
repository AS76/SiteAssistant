// H2.1 T8b — bounded quarantine lease for offline sensitive state.
//
// The quarantined offline queue is retained for at most 30 days unless the
// original identity signs back in or the user discards it explicitly. These
// tests run against the mock IndexedDB with an injectable short lease and a
// controlled clock: no sleeps, no real IndexedDB, no server.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import {
  LEGACY_LEASE_MIGRATION_EPOCH, QUARANTINE_LEASE_MS, createOfflineStore, scopeFor,
} from '../app/offline.mjs';
import { messages } from '../app/i18n.mjs';
import { offlineBannerState } from '../app/domain.mjs';
import { mockIndexedDB, mockLocks } from './helpers/indexeddb.mjs';

const baseUrl = 'https://example.invalid';
const userId = 'synthetic-user';
const otherUserId = 'other-user';
const scope = scopeFor(baseUrl, userId);
const otherScope = scopeFor(baseUrl, otherUserId);
const otherSiteScope = scopeFor('https://other.invalid', userId);
const DAY = 24 * 60 * 60 * 1000;
const LEASE = 3 * DAY;
const START = Date.parse('2026-12-01T00:00:00Z');
const task = { siteId: 'synthetic-site', title: 'Synthetic task', assignee: 'Executor', reviewer: 'Verifier', status: 'todo' };
const diary = { siteId: task.siteId, date: '2026-12-02', shift: 'day', actual: 'Synthetic work' };

async function fixture() {
  const indexedDB = mockIndexedDB(), locks = mockLocks();
  let clock = START;
  const store = createOfflineStore({ indexedDB, locks, leaseMs: LEASE, now: () => clock });
  return { store, indexedDB, locks, clock: value => { clock = value; } };
}
// Raw row write/delete without a store helper, for state the pre-T8b code left
// behind (a scope without any quarantine marker).
async function rawTx(store, names, run) {
  const db = await store.openDb();
  await new Promise((resolve, reject) => {
    const tx = db.transaction(names, 'readwrite');
    tx.oncomplete = resolve;
    tx.onabort = tx.onerror = () => reject(tx.error);
    run(tx);
  });
}
const deleteMirror = (store, id) => rawTx(store, ['mirror'], tx => tx.objectStore('mirror').delete(id));
const putMapping = (store, id, value) => rawTx(store, ['mappings'], tx => tx.objectStore('mappings').put({ id, value }));

test('the 30-day lease parameter is stable and the store accepts a shorter injectable lease', () => {
  assert.equal(QUARANTINE_LEASE_MS, 30 * 24 * 60 * 60 * 1000);
  assert.match(LEGACY_LEASE_MIGRATION_EPOCH, /^\d{4}-\d{2}-\d{2}T00:00:00Z$/);
  assert.ok(Number.isFinite(Date.parse(LEGACY_LEASE_MIGRATION_EPOCH)));
});

test('a quarantined scope keeps its queue and shows the remaining lease before the boundary', async () => {
  const f = await fixture();
  f.clock(START);
  await f.store.setMirror('active', { scope, baseUrl, session: { user: { id: userId } } });
  await f.store.setMirror(`state:${scope}`, { tasks: [{ id: 'readable' }] });
  const op = await f.store.enqueue({ scope, op_type: 'create_task', payload: task });
  await f.store.quarantineScope(scope);
  await f.store.setMirror('active', null);
  // Quarantine removes the readable copy, keeps the queue and records the lease.
  assert.equal(await f.store.getMirror(`state:${scope}`), undefined);
  assert.deepEqual(await f.store.listOps(scope), [op]);
  const status = await f.store.getQuarantineStatus(scope);
  assert.equal(status.scope, scope);
  assert.equal(status.expiresAt, START + LEASE);
  assert.equal(status.remainingMs, LEASE);
  assert.equal(await f.store.getQuarantineStatus(otherScope), null, 'another scope has no quarantine');
  // Just before the boundary nothing is evicted.
  f.clock(START + LEASE - 1);
  assert.deepEqual(await f.store.runQuarantineMaintenance(), { migrated: [], expired: [] });
  assert.deepEqual(await f.store.listOps(scope), [op]);
  assert.equal((await f.store.getQuarantineStatus(scope)).remainingMs, 1);
});

test('the boundary evicts exactly the expired scope: queue, mappings, mirror, marker, cache pointer untouched elsewhere', async () => {
  const f = await fixture();
  f.clock(START);
  await f.store.setMirror('active', { scope, baseUrl, session: { user: { id: userId } } });
  await f.store.setMirror(`state:${scope}`, { tasks: [] });
  await f.store.enqueue({ scope, op_type: 'create_task', payload: task });
  await putMapping(f.store, `${scope}:client-id`, { id: 'server-id' });
  // A second site's quarantined work must survive the first scope's expiry.
  const otherOp = await f.store.enqueue({ scope: otherScope, op_type: 'create_diary', payload: diary });
  await f.store.setMirror(`state:${otherScope}`, { diary: [{ id: 'other-readable' }] });
  await f.store.quarantineScope(scope);
  // The second scope is quarantined later, so its lease outlives the boundary.
  f.clock(START + 1 * DAY);
  await f.store.quarantineScope(otherScope);
  // The active pointer now refers to a different account; eviction must keep it.
  await f.store.setMirror('active', { scope: otherSiteScope, baseUrl });

  f.clock(START + LEASE);
  assert.deepEqual(await f.store.runQuarantineMaintenance(), { migrated: [], expired: [scope] });
  assert.deepEqual(await f.store.listOps(scope), []);
  assert.equal(await f.store.getMirror(`state:${scope}`), undefined);
  assert.equal(await f.store.getQuarantineStatus(scope), null);
  assert.equal(await f.store.confirmedCreation(scope, 'client-id'), undefined);
  // The other account's scope, its queue, mirror, mapping data and the active
  // pointer to a third scope are all intact. Its readable state was removed by
  // its own quarantine, not by the other scope's expiry.
  assert.deepEqual(await f.store.listOps(otherScope), [otherOp]);
  assert.equal(await f.store.getMirror(`state:${otherScope}`), undefined);
  assert.ok(await f.store.getQuarantineStatus(otherScope));
  assert.deepEqual(await f.store.getMirror('active'), { scope: otherSiteScope, baseUrl });
  // Maintenance is idempotent for the already-evicted scope.
  f.clock(START + LEASE + 1);
  assert.deepEqual(await f.store.runQuarantineMaintenance(), { migrated: [], expired: [] });
});

test('maintenance waits for an in-progress sync lock before reading or evicting', async () => {
  const f = await fixture();
  f.clock(START);
  await f.store.setMirror('active', { scope, baseUrl });
  const op = await f.store.enqueue({ scope, op_type: 'create_task', payload: task });
  await f.store.quarantineScope(scope);
  await f.store.setMirror('active', null);
  f.clock(START + LEASE);

  let release;
  const gate = new Promise(resolve => { release = resolve; });
  let lockEntered = false;
  const held = f.store.withSyncLock(async () => { lockEntered = true; await gate; });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(lockEntered, true, 'the test holds the sync lock');

  let settled = false;
  const maintenance = f.store.runQuarantineMaintenance().then(report => { settled = true; return report; });
  for (let i = 0; i < 20; i++) await new Promise(resolve => setImmediate(resolve));
  assert.equal(settled, false, 'maintenance is serialized behind the in-progress sync lock');
  assert.deepEqual(await f.store.listOps(scope), [op], 'nothing is evicted while the lock is held');

  release();
  await held;
  assert.deepEqual(await maintenance, { migrated: [], expired: [scope] });
  assert.deepEqual(await f.store.listOps(scope), []);
});

test('a scope reactivated or with a cleared marker before maintenance is not evicted', async () => {
  const f = await fixture();
  f.clock(START);
  await f.store.setMirror('active', { scope, baseUrl });
  const op = await f.store.enqueue({ scope, op_type: 'create_task', payload: task });
  const otherOp = await f.store.enqueue({ scope: otherScope, op_type: 'create_diary', payload: diary });
  await f.store.quarantineScope(scope);
  await f.store.quarantineScope(otherScope);
  await f.store.setMirror('active', null);

  // A concurrent tab signs the original identity back in before maintenance runs.
  await f.store.setMirror('active', { scope, baseUrl, session: { user: { id: userId } } });
  // Another scope's quarantine marker is cleared while its old expiry has elapsed.
  await f.store.clearQuarantine(otherScope);
  f.clock(START + LEASE);
  assert.deepEqual(await f.store.runQuarantineMaintenance(), { migrated: [otherScope], expired: [] });
  assert.deepEqual(await f.store.listOps(scope), [op], 'the active scope keeps its queue');
  assert.deepEqual(await f.store.listOps(otherScope), [otherOp], 'a cleared marker is not treated as expired');
  assert.ok(await f.store.getQuarantineStatus(otherScope), 'the cleared scope receives a fresh legacy marker instead of eviction');
});

test('discard removes exactly one quarantined scope and preserves another site’s queue', async () => {
  const f = await fixture();
  f.clock(START);
  await f.store.setMirror('active', { scope, baseUrl });
  await f.store.setMirror(`state:${scope}`, { tasks: [] });
  await f.store.enqueue({ scope, op_type: 'create_task', payload: task });
  const otherOp = await f.store.enqueue({ scope: otherScope, op_type: 'create_task', payload: task });
  await f.store.setMirror(`state:${otherScope}`, { tasks: [{ id: 'other' }] });
  await f.store.quarantineScope(scope);
  await f.store.quarantineScope(otherScope);
  await f.store.setMirror('active', { scope: otherScope, baseUrl });

  assert.equal(await f.store.discardQuarantine(scope), true);
  assert.deepEqual(await f.store.listOps(scope), []);
  assert.equal(await f.store.getQuarantineStatus(scope), null);
  assert.equal(await f.store.getMirror(`state:${scope}`), undefined);
  // The other site's quarantine and its queue are untouched; its active pointer
  // survives because the discard targets the exact other scope.
  assert.deepEqual(await f.store.listOps(otherScope), [otherOp]);
  assert.equal(await f.store.getMirror(`state:${otherScope}`), undefined, 'the other scope keeps its quarantined (unreadable) state');
  assert.ok(await f.store.getQuarantineStatus(otherScope));
  assert.deepEqual(await f.store.getMirror('active'), { scope: otherScope, baseUrl });
});

test('a stale discard after reactivation or with a missing marker deletes nothing', async () => {
  const f = await fixture();
  f.clock(START);
  await f.store.setMirror('active', { scope, baseUrl, session: { user: { id: userId } } });
  const original = await f.store.enqueue({ scope, op_type: 'create_task', payload: task });
  await f.store.quarantineScope(scope);
  await f.store.setMirror('active', null);

  // Another tab signs the original identity back in and queues new work while
  // the first tab still shows the stale discard button for the same scope.
  const active = { scope, baseUrl, session: { user: { id: userId } } };
  await f.store.setMirror('active', active);
  const queued = await f.store.enqueue({ scope, op_type: 'create_task', payload: { ...task, title: 'New work' } });
  assert.equal(await f.store.discardQuarantine(scope), false);
  assert.deepEqual((await f.store.listOps(scope)).map(op => op.id), [original.id, queued.id]);
  assert.deepEqual(await f.store.getMirror('active'), active);
  assert.ok(await f.store.getQuarantineStatus(scope), 'the marker stays untouched when discard is rejected');

  // A reactivated scope with its marker cleared must also survive a stale discard.
  await f.store.clearQuarantine(scope);
  const newer = await f.store.enqueue({ scope, op_type: 'create_task', payload: { ...task, title: 'Newer work' } });
  assert.equal(await f.store.discardQuarantine(scope), false);
  assert.deepEqual((await f.store.listOps(scope)).map(op => op.id), [original.id, queued.id, newer.id]);
  assert.deepEqual(await f.store.getMirror('active'), active);

  // Missing marker on an inactive scope is a no-op and preserves the active pointer.
  const g = await fixture();
  g.clock(START);
  await g.store.setMirror('active', { scope: otherScope, baseUrl });
  const kept = await g.store.enqueue({ scope, op_type: 'create_diary', payload: diary });
  assert.equal(await g.store.discardQuarantine(scope), false);
  assert.deepEqual((await g.store.listOps(scope)).map(op => op.id), [kept.id]);
  assert.deepEqual(await g.store.getMirror('active'), { scope: otherScope, baseUrl });
});

test('listQuarantineStatuses lists inactive quarantined markers sorted and excludes active or mismatched markers', async () => {
  const f = await fixture();
  f.clock(START);
  const thirdScope = scopeFor('https://third.invalid', userId);
  for (const value of [scope, otherScope, thirdScope]) await f.store.quarantineScope(value);
  // A mismatched marker value under a quarantine key must not be listed.
  await f.store.setMirror('quarantine:not-a-scope', { scope: otherScope, expiresAt: START + LEASE });
  await f.store.setMirror('active', { scope: otherScope, baseUrl });
  f.clock(START + DAY);
  const statuses = await f.store.listQuarantineStatuses();
  assert.deepEqual(statuses.map(entry => entry.scope), [scope, thirdScope]);
  for (const entry of statuses) {
    assert.equal(entry.expiresAt, START + LEASE);
    assert.equal(entry.remainingMs, LEASE - DAY);
    assert.equal(entry.leaseMs, LEASE);
  }
  // When no scope is active, every valid marker is listed.
  await f.store.setMirror('active', null);
  assert.deepEqual((await f.store.listQuarantineStatuses()).map(entry => entry.scope), [otherScope, scope, thirdScope]);
});

test('a fresh verified session of the same user and scope replays unexpired quarantined work', async () => {
  const f = await fixture();
  f.clock(START);
  await f.store.setMirror('active', { scope, baseUrl, session: { user: { id: userId } } });
  const op = await f.store.enqueue({ scope, op_type: 'create_task', payload: task });
  await f.store.quarantineScope(scope);
  await f.store.setMirror('active', null);
  f.clock(START + 1 * DAY);
  assert.deepEqual(await f.store.runQuarantineMaintenance(), { migrated: [], expired: [] });
  // The app clears the marker only after a verified api.me() of the same identity.
  await f.store.clearQuarantine(scope);
  const session = { user: { id: userId } };
  await f.store.setMirror('active', { scope, baseUrl, session });
  const api = {
    baseUrl,
    me: async () => session,
    createTask: async (payload, { idempotencyKey }) => {
      assert.equal(idempotencyKey, op.idempotency_key);
      return { ...payload, id: 'server-task' };
    },
  };
  assert.deepEqual(await f.store.replayOps(api, { scope, userId }), { confirmed: 1, failed: 0, pending: 0 });
  assert.deepEqual(await f.store.listOps(scope), []);
  assert.equal(await f.store.getQuarantineStatus(scope), null);
});

test('legacy quarantined scopes get a lease from the newest stored operation time and are never expired by the migration', async () => {
  const f = await fixture();
  f.clock(START);
  await f.store.setMirror('active', { scope, baseUrl, session: { user: { id: userId } } });
  // Pre-T8b quarantine: state removed, active cleared, no lease marker at all.
  const op = await f.store.enqueue({ scope, op_type: 'create_task', payload: task, created_at: '2026-11-30T12:00:00Z' });
  await deleteMirror(f.store, `state:${scope}`);
  await f.store.setMirror('active', null);
  assert.equal(await f.store.getQuarantineStatus(scope), null);

  const report = await f.store.runQuarantineMaintenance();
  assert.deepEqual(report, { migrated: [scope], expired: [] });
  // Conservative known stored time: the lease starts at the newest operation.
  const marker = await f.store.getQuarantineStatus(scope);
  assert.equal(marker.legacy, true);
  assert.equal(marker.expiresAt, Date.parse(op.created_at) + LEASE);
  assert.ok(marker.expiresAt < START + LEASE, 'the stored operation time bounds the lease, not the migration moment');
  assert.deepEqual(await f.store.listOps(scope), [op], 'the migration pass never destroys queued work');
  // A re-run keeps the initialized marker instead of re-migrating or expiring.
  assert.deepEqual(await f.store.runQuarantineMaintenance(), { migrated: [], expired: [] });
});

test('a legacy scope whose stored operation time predates the lease gets one final grace window at first open', async () => {
  const f = await fixture();
  f.clock(START);
  await f.store.setMirror('active', { scope, baseUrl, session: { user: { id: userId } } });
  // A valid operation timestamp older than the lease: computed candidate is in the past.
  const oldCreatedAt = '2026-11-20T00:00:00Z';
  assert.ok(Date.parse(oldCreatedAt) + LEASE < START);
  const op = await f.store.enqueue({ scope, op_type: 'create_task', payload: task, created_at: oldCreatedAt });
  await deleteMirror(f.store, `state:${scope}`);
  await f.store.setMirror('active', null);

  // First maintenance/migration pass never evicts; it grants one final full lease.
  assert.deepEqual(await f.store.runQuarantineMaintenance(), { migrated: [scope], expired: [] });
  const marker = await f.store.getQuarantineStatus(scope);
  assert.equal(marker.legacy, true);
  assert.equal(marker.expiresAt, START + LEASE);
  assert.deepEqual(await f.store.listOps(scope), [op], 'the migration pass preserves the queue');

  // Normal expiry applies after the grace marker: preserved just before the boundary.
  f.clock(START + LEASE - 1);
  assert.deepEqual(await f.store.runQuarantineMaintenance(), { migrated: [], expired: [] });
  assert.deepEqual(await f.store.listOps(scope), [op]);
  // Evicted exactly at the new expiry boundary.
  f.clock(START + LEASE);
  assert.deepEqual(await f.store.runQuarantineMaintenance(), { migrated: [], expired: [scope] });
  assert.deepEqual(await f.store.listOps(scope), []);
  assert.equal(await f.store.getQuarantineStatus(scope), null);
});

test('legacy scopes with an unreadable operation time fall back to the bounded migration date', async () => {
  const f = await fixture();
  f.clock(START);
  await f.store.setMirror('active', { scope, baseUrl, session: { user: { id: userId } } });
  await f.store.enqueue({ scope, op_type: 'create_task', payload: task, created_at: 'not-a-timestamp' });
  await deleteMirror(f.store, `state:${scope}`);
  await f.store.setMirror('active', null);

  assert.deepEqual(await f.store.runQuarantineMaintenance(), { migrated: [scope], expired: [] });
  const marker = await f.store.getQuarantineStatus(scope);
  assert.equal(marker.legacy, true);
  // Unreadable time → the fixed migration epoch, still clamped to stay in the future.
  assert.equal(marker.expiresAt, Date.parse(LEGACY_LEASE_MIGRATION_EPOCH) + LEASE);
});

test('a different user, site or base URL cannot replay a quarantined scope and the queue never leaks into the new session', async () => {
  const f = await fixture();
  f.clock(START);
  await f.store.setMirror('active', { scope, baseUrl, session: { user: { id: userId } } });
  const original = await f.store.enqueue({ scope, op_type: 'create_task', payload: task });
  await f.store.quarantineScope(scope);
  await f.store.setMirror('active', null);

  // A different account becomes active and its own queue replays normally.
  const otherOp = await f.store.enqueue({ scope: otherScope, op_type: 'create_task', payload: { ...task, siteId: 'other-site' } });
  const session = { user: { id: otherUserId } };
  const keys = [];
  const api = {
    baseUrl,
    me: async () => session,
    createTask: async (payload, { idempotencyKey }) => { keys.push(idempotencyKey); return { ...payload, id: 'other-server-task' }; },
  };
  await f.store.setMirror('active', { scope: otherScope, baseUrl, session });
  assert.deepEqual(await f.store.replayOps(api, { scope: otherScope, userId: otherUserId }), { confirmed: 1, failed: 0, pending: 0 });
  assert.deepEqual(keys, [otherOp.idempotency_key]);
  // The original scope's work stays quarantined: no leak into the new session.
  assert.deepEqual(await f.store.listOps(scope), [original]);
  assert.deepEqual(await f.store.listOps(otherScope), []);
  // Selecting the cached scope without its identity replays nothing.
  assert.deepEqual(await f.store.replayOps(api, { scope, userId: otherUserId }), { confirmed: 0, failed: 0, pending: 0 });
  assert.deepEqual(await f.store.listOps(scope), [original]);
  // A different base URL blocks replay even with the right scope string shape.
  const otherBase = { baseUrl: 'https://other.invalid', me: async () => session, createTask: async () => assert.fail('never called') };
  assert.deepEqual(await f.store.replayOps(otherBase, { scope, userId: otherUserId }), { confirmed: 0, failed: 0, pending: 0 });
  // An unexpired quarantine is not evicted for the other account's benefit.
  f.clock(START + LEASE - 1);
  assert.deepEqual(await f.store.runQuarantineMaintenance(), { migrated: [], expired: [] });
  assert.deepEqual(await f.store.listOps(scope), [original]);
});

test('a fresh auth denial quarantines the queue, drops readable state and clears every scoped API data cache', async () => {
  const { createContext, runInContext } = await import('node:vm');
  const source = await readFile(new URL('../app/app.mjs', import.meta.url), 'utf8');
  const start = source.indexOf('async function forgetActive() {');
  const end = source.indexOf('async function runLeaseMaintenance() {');
  assert.ok(start >= 0 && end > start);
  const fragment = source.slice(start, end);
  const cachesMap = new Map([
    [`siteassistant-v15-114-shell`, 'shell'],
    [`siteassistant-v15-114-data-${encodeURIComponent(scope)}`, 'cached'],
    [`siteassistant-v15-114-data-${encodeURIComponent(otherScope)}`, 'other'],
  ]);
  const calls = [];
  const caches = {
    async keys() { return [...cachesMap.keys()]; },
    async delete(key) { calls.push(['delete-cache', key]); return cachesMap.delete(key); },
  };
  // Queue present → quarantineScope + clear active + drop every -data- cache.
  const context = createContext({
    storageReady: true,
    getMirror: async id => (id === 'active' ? { scope, baseUrl } : null),
    listOps: async () => [{ id: 'pending-1' }],
    purgeScope: async () => calls.push(['purge']),
    quarantineScope: async value => calls.push(['quarantine', value]),
    setMirror: async (id, value) => calls.push(['set', id, value]),
    window: { caches },
    caches,
  });
  runInContext(fragment, context);
  await context.forgetActive();
  assert.deepEqual(calls.filter(call => call[0] === 'quarantine'), [['quarantine', scope]]);
  assert.deepEqual(calls.filter(call => call[0] === 'set'), [['set', 'active', null]]);
  assert.equal(calls.some(call => call[0] === 'purge'), false);
  assert.equal(cachesMap.has(`siteassistant-v15-114-data-${encodeURIComponent(scope)}`), false);
  assert.equal(cachesMap.has(`siteassistant-v15-114-data-${encodeURIComponent(otherScope)}`), false);
  assert.equal(cachesMap.has('siteassistant-v15-114-shell'), true, 'the shell cache is never touched');

  // Empty queue → the whole scope is purged, still with the data caches gone.
  calls.length = 0;
  const empty = createContext({
    storageReady: true,
    getMirror: async id => (id === 'active' ? { scope, baseUrl } : null),
    listOps: async () => [],
    purgeScope: async () => calls.push(['purge']),
    quarantineScope: async () => calls.push(['quarantine']),
    setMirror: async () => calls.push(['set']),
    window: { caches },
    caches,
  });
  runInContext(fragment, empty);
  await empty.forgetActive();
  assert.ok(calls.some(call => call[0] === 'purge'));
  assert.equal(calls.some(call => call[0] === 'quarantine'), false);
  assert.equal(calls.some(call => call[0] === 'set'), false);

  // No Cache API in the browser → no cache access at all, no failure.
  calls.length = 0;
  const noCaches = createContext({
    storageReady: true,
    getMirror: async () => ({ scope, baseUrl }),
    listOps: async () => [],
    purgeScope: async () => calls.push(['purge']),
    quarantineScope: async () => calls.push(['quarantine']),
    setMirror: async () => calls.push(['set']),
    window: {},
  });
  runInContext(fragment, noCaches);
  await noCaches.forgetActive();
  assert.ok(calls.some(call => call[0] === 'purge'));
});

test('an expired quarantine removes only the matching scope data cache when the browser supports it', async () => {
  const { createContext, runInContext } = await import('node:vm');
  const source = await readFile(new URL('../app/app.mjs', import.meta.url), 'utf8');
  const start = source.indexOf('async function runLeaseMaintenance() {');
  const end = source.indexOf('// Status of the scope locked on this device');
  assert.ok(start >= 0 && end > start);
  const fragment = source.slice(start, end);
  const cachesMap = new Map([
    [`siteassistant-v15-114-shell`, 'shell'],
    [`siteassistant-v15-114-data-${encodeURIComponent(scope)}`, 'expired'],
    [`siteassistant-v15-114-data-${encodeURIComponent(otherScope)}`, 'other'],
  ]);
  const caches = {
    async keys() { return [...cachesMap.keys()]; },
    async delete(key) { return cachesMap.delete(key); },
  };
  const context = createContext({
    storageReady: true,
    runQuarantineMaintenance: async () => ({ migrated: [], expired: [scope] }),
    window: { caches },
    caches,
    storageError: false,
    encodeURIComponent,
  });
  runInContext(fragment, context);
  assert.deepEqual(await context.runLeaseMaintenance(), { migrated: [], expired: [scope] });
  assert.equal(cachesMap.has(`siteassistant-v15-114-data-${encodeURIComponent(scope)}`), false, 'the expired scope data cache is removed');
  assert.equal(cachesMap.has(`siteassistant-v15-114-data-${encodeURIComponent(otherScope)}`), true, 'another scope cache survives');
  assert.equal(cachesMap.has('siteassistant-v15-114-shell'), true, 'the shell cache survives');

  // Without the Cache API the maintenance still reports and never throws.
  const bare = createContext({ storageReady: true, runQuarantineMaintenance: async () => ({ migrated: [], expired: [scope] }), window: {}, storageError: false, encodeURIComponent });
  runInContext(fragment, bare);
  assert.deepEqual(await bare.runLeaseMaintenance(), { migrated: [], expired: [scope] });

  // Storage unavailable → nothing to do, no failure.
  const blocked = createContext({ storageReady: false, runQuarantineMaintenance: async () => assert.fail('never called'), window: {}, storageError: false, encodeURIComponent });
  runInContext(fragment, blocked);
  assert.equal(JSON.stringify(await blocked.runLeaseMaintenance()), JSON.stringify({ migrated: [], expired: [] }));
});

test('the device-lock screen shows the remaining lease with a discard command, or the expiry, in IT and EN', async () => {
  const { createContext, runInContext } = await import('node:vm');
  for (const language of ['it', 'en']) {
    for (const key of ['deviceLockRemaining', 'deviceLockExpired', 'deviceLockDiscard', 'deviceLockDiscarded', 'deviceLocked']) {
      assert.ok(Object.hasOwn(messages[language], key) && messages[language][key].trim(), `${language}: ${key}`);
    }
    assert.match(messages[language].deviceLockRemaining, /\{days\}/);
    // Disconnected-device disclaimers are not translated into a server wipe.
    if (language === 'it') assert.match(messages[language].deviceLockExpired, /non viene cancellato dal server/);
    else assert.match(messages[language].deviceLockExpired, /not wiped by the server/);
  }
  assert.doesNotMatch(messages.it.deviceLockExpired, /cancellazione remota/i);
  assert.doesNotMatch(messages.en.deviceLockExpired, /remote wipe/i);

  const source = await readFile(new URL('../app/app.mjs', import.meta.url), 'utf8');
  const start = source.indexOf('function deviceLockHtml() {');
  const end = source.indexOf('async function discardDeviceLock(scope) {');
  assert.ok(start >= 0 && end > start);
  const fragment = source.slice(start, end);
  const escape = value => String(value ?? '').replace(/[&<>"']/g, character =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);
  for (const language of ['it', 'en']) {
    const t = key => messages[language][key];
    const remaining = createContext({ deviceLocked: () => scope, deviceLockStatus: { scope, expiresAt: 0, remainingMs: 2 * DAY + 5 * 60 * 60 * 1000 }, quarantineEntries: [], esc: escape, t });
    runInContext(fragment, remaining);
    const html = remaining.deviceLockHtml();
    assert.match(html, /data-device-lock="remaining"/);
    assert.match(html, /data-command="discard-lock"/);
    assert.match(html, /data-login-text="deviceLockRemaining" data-login-days="3"/);
    assert.match(html, /data-login-text="deviceLockDiscard"/);
    assert.ok(html.includes(t('deviceLockRemaining').replace('{days}', 3)), `${language}: remaining days text`);
    assert.ok(html.includes(t('deviceLockDiscard')), `${language}: discard label`);

    const expired = createContext({ deviceLocked: () => scope, deviceLockStatus: { scope, expired: true }, quarantineEntries: [], esc: escape, t });
    runInContext(fragment, expired);
    const expiredHtml = expired.deviceLockHtml();
    assert.match(expiredHtml, /data-device-lock="expired"/);
    assert.match(expiredHtml, /data-login-text="deviceLockExpired"/);
    assert.ok(expiredHtml.includes(t('deviceLockExpired')), `${language}: expired text`);
    assert.doesNotMatch(expiredHtml, /discard-lock/);

    const otherScopeStatus = createContext({ deviceLocked: () => scope, deviceLockStatus: { scope: otherScope, expired: true }, quarantineEntries: [], esc: escape, t });
    runInContext(fragment, otherScopeStatus);
    const otherHtml = otherScopeStatus.deviceLockHtml();
    assert.match(otherHtml, /data-device-lock="unknown"/, `${language}: another scope's expiry is not shown`);
    assert.match(otherHtml, /data-login-text="deviceLocked"/);
    assert.doesNotMatch(otherHtml, /data-device-lock="expired"/);

    const unlocked = createContext({ deviceLocked: () => null, deviceLockStatus: null, quarantineEntries: [], esc: escape, t });
    runInContext(fragment, unlocked);
    assert.equal(unlocked.deviceLockHtml(), '');
  }
});

test('the device-lock panel localizes in place on an IT/EN switch, preserving remaining days', async () => {
  const { createContext, runInContext } = await import('node:vm');
  const source = await readFile(new URL('../app/app.mjs', import.meta.url), 'utf8');
  const start = source.indexOf('function localizeLogin(form) {');
  const end = source.indexOf('// The cover CTA and the topbar link target', start);
  assert.ok(start >= 0 && end > start);
  const fragment = source.slice(start, end);
  const label = (key, loginDays) => ({
    dataset: loginDays === undefined ? { loginText: key } : { loginText: key, loginDays: String(loginDays) },
    textContent: '',
  });
  const remaining = label('deviceLockRemaining', 3);
  const expired = label('deviceLockExpired');
  const discard = label('deviceLockDiscard');
  const unknown = label('deviceLocked');
  const elements = [remaining, expired, discard, unknown];
  const main = { querySelectorAll: selector => (selector === '[data-login-text]' ? elements : []) };
  let lang = 'it';
  const context = createContext({
    $: selector => (selector === '#main' ? main : null),
    language: lang,
    t: key => messages[lang][key],
    contactHref: () => `/privacy?lang=${lang}`,
  });
  runInContext(fragment, context);
  context.localizeLogin(null);
  assert.equal(remaining.textContent, messages.it.deviceLockRemaining.replace('{days}', 3));
  assert.equal(expired.textContent, messages.it.deviceLockExpired);
  assert.equal(discard.textContent, messages.it.deviceLockDiscard);
  assert.equal(unknown.textContent, messages.it.deviceLocked);
  const itRemaining = remaining.textContent;
  lang = 'en';
  context.localizeLogin(null);
  assert.equal(remaining.textContent, messages.en.deviceLockRemaining.replace('{days}', 3));
  assert.notEqual(remaining.textContent, itRemaining);
  assert.equal(remaining.dataset.loginDays, '3');
  assert.equal(expired.textContent, messages.en.deviceLockExpired);
  assert.equal(discard.textContent, messages.en.deviceLockDiscard);
  assert.equal(unknown.textContent, messages.en.deviceLocked);
});

test('refreshLeaseState keeps the expired notice across a repeated refresh until discard or scope change', async () => {
  const { createContext, runInContext } = await import('node:vm');
  const source = await readFile(new URL('../app/app.mjs', import.meta.url), 'utf8');
  const start = source.indexOf('let deviceLockStatus = null;');
  const end = source.indexOf('async function flushLogout() {');
  assert.ok(start >= 0 && end > start);
  const fragment = source.slice(start, end);
  const escape = value => String(value ?? '').replace(/[&<>"']/g, character =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);
  let locked = scope;
  let reports = [{ migrated: [], expired: [scope] }, { migrated: [], expired: [] }];
  const calls = [];
  const context = createContext({
    storageReady: true,
    storageError: false,
    pendingOps: [],
    runLeaseMaintenance: async () => {
      const report = reports.shift() ?? { migrated: [], expired: [] };
      calls.push(['maintenance', report]);
      return report;
    },
    deviceLocked: () => locked,
    getQuarantineStatus: async value => value === scope ? { scope, expiresAt: START + LEASE, remainingMs: LEASE } : null,
    listQuarantineStatuses: async () => [],
    esc: escape,
    t: key => messages.en[key],
    accountLock: async run => run(),
    discardQuarantine: async value => { calls.push(['discard', value]); return true; },
    clearDeviceLock: () => { locked = null; calls.push(['clear-lock']); },
    render: () => calls.push(['render']),
    toast: key => calls.push(['toast', key]),
    window: {},
  });
  runInContext(fragment, context);
  const currentStatus = () => {
    const value = runInContext('deviceLockStatus', context);
    return value == null ? value : JSON.parse(JSON.stringify(value));
  };

  await context.refreshLeaseState();
  assert.deepEqual(currentStatus(), { scope, expired: true });
  assert.match(context.deviceLockHtml(), /data-device-lock="expired"/);
  // A second refresh sees no new expiry report but must not reset the notice.
  await context.refreshLeaseState();
  assert.deepEqual(currentStatus(), { scope, expired: true });
  assert.match(context.deviceLockHtml(), /data-device-lock="expired"/);

  // A different locked scope resets the previous scope's expired notice.
  locked = otherScope;
  await context.refreshLeaseState();
  assert.equal(currentStatus(), null);
  assert.match(context.deviceLockHtml(), /data-device-lock="unknown"/);
  assert.doesNotMatch(context.deviceLockHtml(), /data-device-lock="expired"/);

  // Discard clears both the lock and its in-memory status.
  locked = scope;
  reports = [{ migrated: [], expired: [scope] }];
  await context.refreshLeaseState();
  assert.deepEqual(currentStatus(), { scope, expired: true });
  await context.discardDeviceLock(scope);
  assert.equal(currentStatus(), null);
  assert.equal(context.deviceLockHtml(), '');
  assert.ok(calls.some(call => call[0] === 'discard' && call[1] === scope));
});

test('refreshLeaseState preserves an expiry notice without a device lock until a verified session or a new lock scope', async () => {
  const { createContext, runInContext } = await import('node:vm');
  const source = await readFile(new URL('../app/app.mjs', import.meta.url), 'utf8');
  const lockStart = source.indexOf('let deviceLockStatus = null;');
  const lockEnd = source.indexOf('async function flushLogout() {');
  const loadStart = source.indexOf('async function loadData(');
  const loadEnd = source.indexOf('async function syncQueue(', loadStart);
  assert.ok(lockStart >= 0 && lockEnd > lockStart && loadStart >= 0 && loadEnd > loadStart);
  const lockFragment = source.slice(lockStart, lockEnd);
  const loadFragment = source.slice(loadStart, loadEnd);
  const escape = value => String(value ?? '').replace(/[&<>"']/g, character =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);
  let locked = null;
  let reports = [];
  let bootstrapCalls = 0;
  const calls = [];
  const context = createContext({
    storageReady: true,
    storageError: false,
    pendingOps: [],
    loading: false,
    loadError: null,
    state: { sites: [], tasks: [], diary: [], attachments: [] },
    session: null,
    offlineScope: undefined,
    actor: '',
    offline: false,
    sessionExpiredNotice: false,
    pendingLanguage: undefined,
    loginLanguage: undefined,
    language: 'en',
    interfaceLanguage: () => 'en',
    renderChrome() {},
    scopeFor: () => scope,
    saveLanguagePreference: async () => {},
    coreCache: new Map(),
    overviewCache: new Map(),
    siteRolesCache: new Map(),
    api: { baseUrl, logout: async () => {} },
    freshApi: {
      me: async () => {
        bootstrapCalls += 1;
        return {
          user: { id: userId, name: 'Synthetic user', language: 'en', shared_demo: false },
          password_change_required: true,
        };
      },
    },
    logoutKey: `logout:${baseUrl}`,
    logoutPending: false,
    getMirror: async () => null,
    setMirror: async () => {},
    clearQuarantine: async () => {},
    runLeaseMaintenance: async () => {
      const report = reports.shift() ?? { migrated: [], expired: [] };
      calls.push(['maintenance', report]);
      return report;
    },
    deviceLocked: () => locked,
    getQuarantineStatus: async value => value === scope ? { scope, expiresAt: START + LEASE, remainingMs: LEASE } : null,
    listQuarantineStatuses: async () => [],
    esc: escape,
    t: key => messages.en[key],
    accountLock: async run => run(),
    discardQuarantine: async () => true,
    clearDeviceLock: () => { locked = null; calls.push(['clear-lock']); },
    render: () => calls.push(['render']),
    toast: key => calls.push(['toast', key]),
    navigator: { onLine: false },
    window: {},
  });
  runInContext(lockFragment, context);
  runInContext(loadFragment, context);
  const currentStatus = () => {
    const value = runInContext('deviceLockStatus', context);
    return value == null ? value : JSON.parse(JSON.stringify(value));
  };

  // No persisted device lock: maintenance expiry still paints the notice.
  reports = [{ migrated: [], expired: [scope] }];
  await context.refreshLeaseState();
  assert.deepEqual(currentStatus(), { scope: null, expired: true });
  assert.match(context.deviceLockHtml(), /data-device-lock="expired"/);
  assert.match(context.deviceLockHtml(), /data-login-text="deviceLockExpired"/);
  assert.doesNotMatch(context.deviceLockHtml(), /discard-lock/);

  // A repeated refresh with an empty report keeps the preserved notice.
  await context.refreshLeaseState();
  assert.deepEqual(currentStatus(), { scope: null, expired: true });
  assert.match(context.deviceLockHtml(), /data-device-lock="expired"/);

  // A different active lock scope never inherits the lock-less expiry.
  locked = otherScope;
  await context.refreshLeaseState();
  assert.equal(currentStatus(), null);
  assert.match(context.deviceLockHtml(), /data-device-lock="unknown"/);
  assert.doesNotMatch(context.deviceLockHtml(), /data-device-lock="expired"/);

  // A verified session bootstrap clears the notice so a later logout cannot show it.
  locked = null;
  reports = [{ migrated: [], expired: [scope] }];
  await context.refreshLeaseState();
  assert.deepEqual(currentStatus(), { scope: null, expired: true });
  await context.loadData();
  assert.equal(bootstrapCalls, 1);
  assert.equal(currentStatus(), null);
  assert.equal(context.deviceLockHtml(), '');
});

test('online logout from an expired device lock keeps the lock-less expiry notice on the login screen', async () => {
  const { createContext, runInContext } = await import('node:vm');
  const source = await readFile(new URL('../app/app.mjs', import.meta.url), 'utf8');
  const lockStart = source.indexOf('let deviceLockStatus = null;');
  const lockEnd = source.indexOf('async function flushLogout() {');
  const loadStart = source.indexOf('async function loadData(');
  const loadEnd = source.indexOf('async function syncQueue(', loadStart);
  assert.ok(lockStart >= 0 && lockEnd > lockStart && loadStart >= 0 && loadEnd > loadStart);
  const escape = value => String(value ?? '').replace(/[&<>"']/g, character =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);
  let locked = scope;
  const calls = [];
  const rendered = [];
  const context = createContext({
    storageReady: true,
    storageError: false,
    pendingOps: [],
    loading: false,
    loadError: null,
    state: { sites: [], tasks: [], diary: [], attachments: [] },
    session: null,
    offlineScope: undefined,
    actor: '',
    offline: false,
    sessionExpiredNotice: false,
    pendingLanguage: undefined,
    loginLanguage: undefined,
    language: 'en',
    interfaceLanguage: () => 'en',
    renderChrome() {},
    scopeFor: () => scope,
    saveLanguagePreference: async () => {},
    coreCache: new Map(),
    overviewCache: new Map(),
    siteRolesCache: new Map(),
    api: { baseUrl, logout: async () => calls.push(['logout']) },
    freshApi: { me: async () => { throw Object.assign(new Error('session expired'), { status: 401 }); } },
    logoutKey: `logout:${baseUrl}`,
    logoutPending: false,
    getMirror: async () => null,
    setMirror: async () => {},
    clearQuarantine: async () => {},
    runLeaseMaintenance: async () => ({ migrated: [], expired: [scope] }),
    deviceLocked: () => locked,
    getQuarantineStatus: async value => value === scope ? { scope, expiresAt: START + LEASE, remainingMs: LEASE } : null,
    listQuarantineStatuses: async () => [],
    esc: escape,
    t: key => messages.en[key],
    accountLock: async run => run(),
    discardQuarantine: async () => true,
    clearDeviceLock: () => { locked = null; calls.push(['clear-lock']); },
    render: () => {
      calls.push(['render', locked]);
      rendered.push(context.deviceLockHtml());
    },
    toast: key => calls.push(['toast', key]),
    navigator: { onLine: true },
    window: {},
  });
  runInContext(source.slice(lockStart, lockEnd), context);
  runInContext(source.slice(loadStart, loadEnd), context);

  await context.loadData();
  const logoutIndex = calls.findIndex(call => call[0] === 'logout');
  const clearIndex = calls.findIndex(call => call[0] === 'clear-lock');
  assert.ok(logoutIndex >= 0 && clearIndex > logoutIndex, 'online logout clears the persisted lock');
  assert.equal(locked, null);
  assert.deepEqual(JSON.parse(JSON.stringify(runInContext('deviceLockStatus', context))),
    { scope: null, expired: true });
  assert.equal(context.loading, false);
  const last = rendered.at(-1);
  assert.match(last, /data-device-lock="expired"/);
  assert.match(last, /data-login-text="deviceLockExpired"/);
});

test('loadData survives a lease maintenance rejection with the device lock set and ends with a neutral lock screen', async () => {
  const { createContext, runInContext } = await import('node:vm');
  const source = await readFile(new URL('../app/app.mjs', import.meta.url), 'utf8');
  const lockStart = source.indexOf('let deviceLockStatus = null;');
  const lockEnd = source.indexOf('async function flushLogout() {');
  const loadStart = source.indexOf('async function loadData(');
  const loadEnd = source.indexOf('async function syncQueue(', loadStart);
  assert.ok(lockStart >= 0 && lockEnd > lockStart && loadStart >= 0 && loadEnd > loadStart);
  const escape = value => String(value ?? '').replace(/[&<>"']/g, character =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);
  let locked = scope;
  let meCalls = 0;
  const rendered = [];
  const context = createContext({
    storageReady: true,
    storageError: false,
    pendingOps: [],
    loading: false,
    loadError: null,
    state: { sites: [{ id: 'stale-site' }], tasks: [], diary: [], attachments: [] },
    session: { user: { id: userId } },
    offlineScope: scope,
    actor: '',
    offline: false,
    sessionExpiredNotice: false,
    pendingLanguage: undefined,
    loginLanguage: undefined,
    language: 'en',
    interfaceLanguage: () => 'en',
    renderChrome() {},
    scopeFor: () => scope,
    saveLanguagePreference: async () => {},
    coreCache: new Map(),
    overviewCache: new Map(),
    siteRolesCache: new Map(),
    api: { baseUrl, logout: async () => { throw new Error('offline'); } },
    freshApi: { me: async () => { meCalls += 1; throw new Error('must not bootstrap'); } },
    logoutKey: `logout:${baseUrl}`,
    logoutPending: false,
    getMirror: async () => null,
    setMirror: async () => {},
    clearQuarantine: async () => {},
    runLeaseMaintenance: async () => { throw new Error('IndexedDB quota'); },
    deviceLocked: () => locked,
    getQuarantineStatus: async () => null,
    listQuarantineStatuses: async () => [],
    esc: escape,
    t: key => messages.en[key],
    accountLock: async run => run(),
    discardQuarantine: async () => true,
    clearDeviceLock: () => { locked = null; },
    render: () => rendered.push(context.deviceLockHtml()),
    toast() {},
    navigator: { onLine: false },
    window: {},
  });
  runInContext(source.slice(lockStart, lockEnd), context);
  runInContext(source.slice(loadStart, loadEnd), context);

  await context.loadData();
  assert.equal(context.loading, false, 'loadData never leaves loading stuck after a maintenance rejection');
  assert.equal(context.session, null);
  assert.equal(meCalls, 0, 'no bootstrap runs while the device remains locked');
  assert.equal(locked, scope);
  assert.equal(runInContext('deviceLockStatus', context), null);
  assert.deepEqual(JSON.parse(JSON.stringify(runInContext('quarantineEntries', context))), []);
  assert.deepEqual(JSON.parse(JSON.stringify(context.state)), { sites: [], tasks: [], diary: [], attachments: [] });
  const last = rendered.at(-1);
  assert.match(last, /data-device-lock="unknown"/);
  assert.match(last, /data-login-text="deviceLocked"/);
});

test('queued offline logout sets the lock and quarantine status before clearSession renders the login screen', async () => {
  const { createContext, runInContext } = await import('node:vm');
  const source = await readFile(new URL('../app/app.mjs', import.meta.url), 'utf8');
  const lockStart = source.indexOf('let deviceLockStatus = null;');
  const lockEnd = source.indexOf('async function flushLogout() {');
  const logoutStart = source.indexOf('async function logout() {');
  const logoutEnd = source.indexOf('async function persistState() {');
  assert.ok(lockStart >= 0 && lockEnd > lockStart && logoutStart >= 0 && logoutEnd > logoutStart);
  const lockFragment = source.slice(lockStart, lockEnd);
  const logoutFragment = source.slice(logoutStart, logoutEnd);
  const escape = value => String(value ?? '').replace(/[&<>"']/g, character =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);
  const expiry = START + LEASE;
  let locked = null;
  let active = { scope, baseUrl };
  let ops = [{ id: 'pending-1', op_type: 'create_task', scope }];
  const calls = [];
  let loginMarkupAtClear = '';
  let refreshCalled = false;
  const context = createContext({
    scope,
    baseUrl,
    offlineScope: scope,
    storageReady: true,
    storageError: false,
    logoutKey: `logout:${baseUrl}`,
    logoutPending: false,
    deviceLocked: () => locked,
    setDeviceLock: value => { locked = value || 'unknown'; calls.push(['set-lock', value]); },
    clearDeviceLock: () => { locked = null; calls.push(['clear-lock']); },
    getMirror: async id => id === 'active' ? active : null,
    listOps: async () => ops,
    quarantineScope: async value => calls.push(['quarantine', value]),
    purgeScope: async (value, key) => calls.push(['purge', value, key]),
    setMirror: async (id, value) => { if (id === 'active') active = value; calls.push(['set', id, value]); },
    errorMessage: error => String(error?.message || error),
    getQuarantineStatus: async value => value === scope
      ? { scope, expiresAt: expiry, remainingMs: 2 * DAY + 5 * 60 * 60 * 1000 } : null,
    listQuarantineStatuses: async () => ops.length
      ? [{ scope, expiresAt: expiry, remainingMs: 2 * DAY + 5 * 60 * 60 * 1000, leaseMs: LEASE }] : [],
    esc: escape,
    t: key => messages.en[key],
    accountLock: async run => run(),
    flushLogout: async () => calls.push(['flush-logout']),
    clearSession: () => {
      loginMarkupAtClear = context.deviceLockHtml();
      calls.push(['clear-session', locked]);
    },
    navigator: { onLine: false },
    window: {},
    accountChannel: { postMessage: () => calls.push(['broadcast']) },
    toast: key => calls.push(['toast', key]),
  });
  runInContext(lockFragment, context);
  const originalRefresh = context.refreshLeaseState;
  context.refreshLeaseState = async (...args) => { refreshCalled = true; return originalRefresh(...args); };
  runInContext(logoutFragment, context);

  await context.logout();
  assert.equal(refreshCalled, false, 'logout does not nest the sync lock through refreshLeaseState');
  assert.deepEqual(JSON.parse(JSON.stringify(runInContext('deviceLockStatus', context))), {
    scope, expiresAt: expiry, remainingMs: 2 * DAY + 5 * 60 * 60 * 1000,
  });
  const setLockIndex = calls.findIndex(call => call[0] === 'set-lock');
  const clearSessionIndex = calls.findIndex(call => call[0] === 'clear-session');
  assert.ok(setLockIndex >= 0 && clearSessionIndex > setLockIndex, 'the device lock is set before clearSession renders');
  assert.deepEqual(calls.find(call => call[0] === 'clear-session'), ['clear-session', scope]);
  assert.match(loginMarkupAtClear, /data-device-lock="remaining"/);
  assert.match(loginMarkupAtClear, /data-command="discard-lock"/);
  assert.match(loginMarkupAtClear, new RegExp(`data-id="${escape(scope).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"`));
  assert.equal(locked, scope);
  assert.ok(calls.some(call => call[0] === 'set' && call[1] === 'active' && call[2] === null));
  assert.ok(calls.some(call => call[0] === 'set' && call[1] === `logout:${baseUrl}` && call[2] === true));

  // A clear (no queued work) logout resets the device lock status.
  ops = [];
  await context.logout();
  assert.equal(runInContext('deviceLockStatus', context), null);
  assert.equal(locked, null);
});

test('a fresh 401 quarantines in forgetActive then loads entries so login controls appear without reload', async () => {
  const { createContext, runInContext } = await import('node:vm');
  const source = await readFile(new URL('../app/app.mjs', import.meta.url), 'utf8');
  const start = source.indexOf('function clearSession(');
  const end = source.indexOf('async function flushLogout() {');
  assert.ok(start >= 0 && end > start);
  const fragment = source.slice(start, end);
  const escape = value => String(value ?? '').replace(/[&<>"']/g, character =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);
  const calls = [];
  const rendered = [];
  const context = createContext({
    reportPrintIntent: null, lastReport: null, originContext: null,
    resetSavedViews() {}, overviewCache: new Map(), siteRolesCache: new Map(),
    wbsCache: new Map(), wbsLoad: null, resetCore() {},
    documentsCache: new Map(), documentsLoading: new Map(),
    correspondenceCache: new Map(), correspondenceLoading: new Map(),
    qualityCache: new Map(), qualityLoading: new Map(),
    wirCache: new Map(), wirLoading: new Map(), wirPlacesCache: new Map(), wirNcrCache: new Map(),
    session: { user: { id: userId } }, pendingLanguage: undefined, language: 'en',
    interfaceLanguage: () => 'en', actor: '', siteId: undefined, loadError: null, offlineScope: scope,
    sessionExpiredNotice: true, pendingOps: [{ id: 'pending-1' }], state: {}, filters: {},
    closeModal() {}, loading: false,
    render: () => { calls.push(['render', context.session === null]); rendered.push(context.deviceLockHtml()); },
    storageReady: true, storageError: false,
    accountLock: async run => { calls.push(['lock-start']); try { return await run(); } finally { calls.push(['lock-end']); } },
    getMirror: async id => id === 'active' ? { scope, baseUrl } : null,
    listOps: async () => [{ id: 'pending-1' }],
    purgeScope: async () => calls.push(['purge']),
    quarantineScope: async value => calls.push(['quarantine', value]),
    setMirror: async (id, value) => calls.push(['set', id, value]),
    runQuarantineMaintenance: async () => ({ migrated: [], expired: [] }),
    listQuarantineStatuses: async () => {
      calls.push(['list-statuses']);
      return [{ scope, expiresAt: START + LEASE, remainingMs: LEASE, leaseMs: LEASE }];
    },
    deviceLocked: () => null, getQuarantineStatus: async () => null,
    discardQuarantine: async () => false, clearDeviceLock() {}, toast() {},
    esc: escape, t: key => messages.en[key], window: {},
  });
  runInContext(fragment, context);
  context.clearSession(true);
  for (let i = 0; i < 20; i++) await new Promise(resolve => setImmediate(resolve));
  const quarantineIndex = calls.findIndex(call => call[0] === 'quarantine' && call[1] === scope);
  const lockEndIndex = calls.findIndex(call => call[0] === 'lock-end');
  const listIndex = calls.findIndex(call => call[0] === 'list-statuses');
  const finalRenderIndex = calls.map(call => call[0]).lastIndexOf('render');
  assert.ok(quarantineIndex >= 0 && lockEndIndex > quarantineIndex, 'quarantine finishes inside the account lock');
  assert.ok(listIndex > lockEndIndex, 'entries load after the account lock is released');
  assert.ok(finalRenderIndex > listIndex, 'the login screen renders entries without a reload');
  const last = rendered.at(-1);
  assert.match(last, /data-command="discard-lock"/);
  assert.ok(last.includes(`data-id="${escape(scope)}"`));
  assert.ok(calls.some(call => call[0] === 'set' && call[1] === 'active' && call[2] === null));
});

test('lease controls render for quarantined entries without a device lock and discard only the exact scope', async () => {
  const { createContext, runInContext } = await import('node:vm');
  const source = await readFile(new URL('../app/app.mjs', import.meta.url), 'utf8');
  const start = source.indexOf('let deviceLockStatus = null;');
  const end = source.indexOf('async function flushLogout() {');
  assert.ok(start >= 0 && end > start);
  const fragment = source.slice(start, end);
  const escape = value => String(value ?? '').replace(/[&<>"']/g, character =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);
  const entries = [
    { scope: otherScope, expiresAt: START + LEASE, remainingMs: DAY, leaseMs: LEASE },
    { scope, expiresAt: START + LEASE, remainingMs: 2 * DAY + 5 * 60 * 60 * 1000, leaseMs: LEASE },
  ];
  let available = [...entries];
  const calls = [];
  const banner = { hidden: true, innerHTML: '' };
  let discardedScope = otherScope;
  const context = createContext({
    storageReady: true,
    storageError: false,
    offline: true,
    swUnavailable: false,
    session: null,
    pendingOps: [{ id: 'op-scope', scope }, { id: 'op-other', scope: otherScope }],
    $: selector => (selector === '#offline-banner' ? banner : null),
    offlineBannerState,
    button: () => '',
    runLeaseMaintenance: async () => ({ migrated: [], expired: [] }),
    listQuarantineStatuses: async () => available,
    deviceLocked: () => null,
    getQuarantineStatus: async () => null,
    accountLock: async run => run(),
    discardQuarantine: async value => {
      calls.push(['discard', value]);
      if (value !== discardedScope) return false;
      available = available.filter(entry => entry.scope !== value);
      return true;
    },
    clearDeviceLock: () => calls.push(['clear-lock']),
    render: () => { calls.push(['render']); context.renderOffline(); },
    toast: key => calls.push(['toast', key]),
    esc: escape,
    t: key => messages.en[key],
    window: {},
  });
  const bannerStart = source.indexOf('let offlineBannerMarkup;');
  const bannerEnd = source.indexOf('async function retryOfflineAttachment(', bannerStart);
  assert.ok(bannerStart >= 0 && bannerEnd > bannerStart);
  runInContext(fragment, context);
  runInContext(source.slice(bannerStart, bannerEnd), context);
  assert.equal(context.deviceLockHtml(), '', 'nothing is rendered before entries are loaded');

  await context.refreshLeaseState();
  assert.equal(JSON.parse(JSON.stringify(runInContext('quarantineEntries', context))).length, 2);
  const html = context.deviceLockHtml();
  assert.equal((html.match(/data-command="discard-lock"/g) || []).length, 2);
  assert.equal((html.match(/data-device-lock="quarantine"/g) || []).length, 2);
  assert.ok(html.includes(messages.en.deviceLockRemaining.replace('{days}', 3)));
  assert.ok(html.includes(messages.en.deviceLockRemaining.replace('{days}', 1)));
  assert.ok(html.includes(`data-command="discard-lock" data-id="${escape(scope)}"`));
  assert.ok(html.includes(`data-command="discard-lock" data-id="${escape(otherScope)}"`));
  assert.doesNotMatch(html, /@/, 'no account email is rendered');
  context.renderOffline();
  assert.ok(banner.innerHTML.includes(`2 ${messages.en.syncPending}`), 'both scopes are pending before discard');

  await context.discardDeviceLock(otherScope);
  assert.deepEqual(calls.filter(call => call[0] === 'discard'), [['discard', otherScope]]);
  const after = context.deviceLockHtml();
  assert.ok(after.includes(`data-id="${escape(scope)}"`));
  assert.ok(!after.includes(`data-id="${escape(otherScope)}"`));
  assert.deepEqual(JSON.parse(JSON.stringify(runInContext('pendingOps', context))), [{ id: 'op-scope', scope }],
    'the discarded scope is removed from in-memory pending operations and the other scope survives');
  assert.ok(banner.innerHTML.includes(`1 ${messages.en.syncPending}`), 'the rendered pending count drops to the surviving scope');
  assert.ok(!banner.innerHTML.includes(`2 ${messages.en.syncPending}`));
  assert.ok(calls.some(call => call[0] === 'toast' && call[1] === messages.en.deviceLockDiscarded));
  assert.equal(calls.some(call => call[0] === 'clear-lock'), false, 'no unrelated lock exists to clear');

  // A rejected discard keeps the entry, does not clear a lock or toast, and refreshes.
  discardedScope = null;
  const beforeRender = calls.filter(call => call[0] === 'render').length;
  const beforeToast = calls.filter(call => call[0] === 'toast').length;
  await context.discardDeviceLock(scope);
  assert.ok(context.deviceLockHtml().includes(`data-id="${escape(scope)}"`));
  assert.deepEqual(JSON.parse(JSON.stringify(runInContext('pendingOps', context))), [{ id: 'op-scope', scope }]);
  assert.equal(calls.filter(call => call[0] === 'render').length, beforeRender + 1);
  assert.equal(calls.filter(call => call[0] === 'toast').length, beforeToast);
});

test('online logout after flushLogout clears the lock but keeps lease controls rendered from markers', async () => {
  const { createContext, runInContext } = await import('node:vm');
  const source = await readFile(new URL('../app/app.mjs', import.meta.url), 'utf8');
  const lockStart = source.indexOf('let deviceLockStatus = null;');
  const lockEnd = source.indexOf('async function flushLogout() {');
  const logoutStart = source.indexOf('async function logout() {');
  const logoutEnd = source.indexOf('async function persistState() {');
  assert.ok(lockStart >= 0 && lockEnd > lockStart && logoutStart >= 0 && logoutEnd > logoutStart);
  const lockFragment = source.slice(lockStart, lockEnd);
  const logoutFragment = source.slice(logoutStart, logoutEnd);
  const escape = value => String(value ?? '').replace(/[&<>"']/g, character =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);
  const expiry = START + LEASE;
  let locked = null;
  let active = { scope, baseUrl };
  let ops = [{ id: 'pending-1', op_type: 'create_task', scope }];
  const calls = [];
  const rendered = [];
  const context = createContext({
    scope,
    baseUrl,
    offlineScope: scope,
    storageReady: true,
    storageError: false,
    logoutKey: `logout:${baseUrl}`,
    logoutPending: false,
    deviceLocked: () => locked,
    setDeviceLock: value => { locked = value || 'unknown'; calls.push(['set-lock', value]); },
    clearDeviceLock: () => { locked = null; calls.push(['clear-lock']); },
    getMirror: async id => id === 'active' ? active : null,
    listOps: async () => ops,
    quarantineScope: async value => calls.push(['quarantine', value]),
    purgeScope: async (value, key) => calls.push(['purge', value, key]),
    setMirror: async (id, value) => { if (id === 'active') active = value; calls.push(['set', id, value]); },
    errorMessage: error => String(error?.message || error),
    getQuarantineStatus: async value => value === scope
      ? { scope, expiresAt: expiry, remainingMs: 2 * DAY + 5 * 60 * 60 * 1000 } : null,
    listQuarantineStatuses: async () => ops.length
      ? [{ scope, expiresAt: expiry, remainingMs: 2 * DAY + 5 * 60 * 60 * 1000, leaseMs: LEASE }] : [],
    esc: escape,
    t: key => messages.en[key],
    accountLock: async run => run(),
    flushLogout: async () => calls.push(['flush-logout']),
    clearSession: () => calls.push(['clear-session', locked]),
    render: () => { calls.push(['render', locked]); rendered.push(context.deviceLockHtml()); },
    navigator: { onLine: true },
    window: {},
    accountChannel: { postMessage: () => calls.push(['broadcast']) },
    toast: key => calls.push(['toast', key]),
  });
  runInContext(lockFragment, context);
  runInContext(logoutFragment, context);

  await context.logout();
  assert.equal(locked, null, 'the online flush revokes the session and clears the device lock');
  const flushIndex = calls.findIndex(call => call[0] === 'flush-logout');
  const clearIndex = calls.findIndex(call => call[0] === 'clear-lock');
  const renderIndex = calls.findIndex((call, index) => index > clearIndex && call[0] === 'render');
  assert.ok(flushIndex >= 0 && clearIndex > flushIndex && renderIndex > clearIndex);
  const last = rendered.at(-1);
  assert.match(last, /data-device-lock="quarantine"/);
  assert.ok(last.includes(`data-command="discard-lock" data-id="${escape(scope)}"`));
  assert.match(last, /data-command="discard-lock"/);
});

test('the docs state the lease, the discard path and the device-local expiry without claiming a server remote wipe', () => {
  const normalise = text => text.replace(/[\u2018\u2019]/g, "'").replace(/[\u201C\u201D]/g, '"');
  const read = path => normalise(readFileSync(new URL(`../docs-site/src/content/docs/${path}`, import.meta.url), 'utf8'));
  const it = read('amministrazione/privacy-checklist.md');
  const en = read('en/amministrazione/privacy-checklist.md');
  assert.match(it, /La quarantena dura al massimo 30 giorni/);
  assert.match(en, /The quarantine lasts at most 30 days/);
  assert.match(it, /con un comando per scartarle subito/);
  assert.match(en, /with a command to discard them immediately/);
  assert.match(it, /la scadenza vale solo quando l'app riapre i dati offline sul dispositivo/);
  assert.match(en, /expiry applies only when the app reopens the offline data on the device/);
  // The disclaimer is a disclaimer, not a remote-wipe claim in disguise.
  assert.match(it, /non cancella un dispositivo scollegato dal server/);
  assert.match(en, /does not wipe a disconnected device from the server/);
  assert.doesNotMatch(it, /cancellazione remota|il server cancella il dispositivo/i);
  assert.doesNotMatch(en, /remote (?:wipe|deletion)|the server (?:wipes|wiped)|wiped by the server/i);
  // The responsabilita pages state what stays during the lease and what the
  // expiry removes, without contradicting the checklist.
  const itResp = read('amministrazione/privacy-responsabilita.md');
  const enResp = read('en/amministrazione/privacy-responsabilita.md');
  assert.match(itResp, /fino alla sincronizzazione, allo scarto esplicito o alla scadenza della quarantena \(30 giorni\)/);
  assert.match(enResp, /until synchronisation, explicit discard or quarantine expiry \(30 days\)/);
  assert.match(itResp, /Il replay non usa mai un'identità memorizzata/);
  assert.match(enResp, /Replay never uses a stored identity/);
});

test('startup does not paint an interactive login before storage, lease and loadData boot complete', async () => {
  const source = await readFile(new URL('../app/app.mjs', import.meta.url), 'utf8');
  const start = source.indexOf('async function start() {');
  const end = source.indexOf('Object.assign(errorKeys', start);
  assert.ok(start >= 0 && end > start);
  const body = source.slice(start, end);
  const openDb = body.indexOf('await openDb()');
  const lease = body.indexOf('await refreshLeaseState()');
  const loadData = body.indexOf('await loadData()');
  assert.ok(openDb > 0 && lease > openDb && loadData > lease, 'start keeps storage, lease and data boot in order');
  assert.doesNotMatch(body.slice(0, loadData), /\brender\s*\(/, 'no cover render before loadData boot');
});

test('render keeps the login cover non-interactive while a session invalidation is still cleaning up', async () => {
  const { createContext, runInContext } = await import('node:vm');
  const source = await readFile(new URL('../app/app.mjs', import.meta.url), 'utf8');
  const start = source.indexOf('function render() {');
  const end = source.indexOf('function go(', start);
  assert.ok(start >= 0 && end > start);
  const main = {
    attributes: {}, html: '', clientMessagesDirty: false, clientMessagesScope: '',
    setAttribute(name, value) { this.attributes[name] = value; },
    get innerHTML() { return this.html; },
    set innerHTML(value) { this.html = value; },
  };
  const context = createContext({
    view: 'overview', session: null, loading: false, loadError: null, sessionInvalidations: 1, siteId: null,
    sessionExpiredNotice: false,
    state: { sites: [], tasks: [], diary: [], attachments: [] }, language: 'it', modalVersion: 0,
    document: { body: { classList: { toggle() {} } } },
    $: selector => selector === '#main' ? main : null,
    t: key => messages.it[key] ?? key, esc: String, button: () => '', supportsPasskeys: () => false,
    renderChrome() {}, todaySkeleton: () => '<span></span>', deviceLockHtml: () => '',
    dateLabel: value => value, operationalDay: () => ({ date: '2026-12-12', shift: 'day' }),
    contactHref: () => '/privacy?lang=it', localizeLogin() {},
  });
  runInContext(source.slice(start, end), context);
  runInContext('render()', context);
  assert.equal(main.attributes['aria-busy'], 'true');
  assert.match(main.innerHTML, /role="status"/);
  assert.doesNotMatch(main.innerHTML, /id="login-form"/, 'no editable login form while cleanup is pending');

  context.sessionInvalidations = 0;
  runInContext('render()', context);
  assert.equal(main.attributes['aria-busy'], 'false');
  assert.match(main.innerHTML, /id="login-form"/);
});

test('clearSession counts pending invalidation renders until lease refresh completes', async () => {
  const { createContext, runInContext } = await import('node:vm');
  const source = await readFile(new URL('../app/app.mjs', import.meta.url), 'utf8');
  const start = source.indexOf('function clearSession(');
  const end = source.indexOf('async function forgetActive() {', start);
  assert.ok(start >= 0 && end > start);
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const renders = [];
  const context = createContext({
    reportPrintIntent: null, lastReport: null, originContext: null,
    resetSavedViews() {}, overviewCache: new Map(), siteRolesCache: new Map(),
    wbsCache: new Map(), wbsLoad: null, resetCore() {},
    documentsCache: new Map(), documentsLoading: new Map(),
    correspondenceCache: new Map(), correspondenceLoading: new Map(),
    qualityCache: new Map(), qualityLoading: new Map(),
    wirCache: new Map(), wirLoading: new Map(), wirPlacesCache: new Map(), wirNcrCache: new Map(),
    session: { user: { id: userId } }, pendingLanguage: undefined, language: 'en',
    interfaceLanguage: () => 'en', actor: '', siteId: undefined, loadError: null,
    offlineScope: scope, sessionExpiredNotice: false, pendingOps: [], state: {}, filters: {},
    closeModal() {}, loading: false,
    render: () => renders.push(runInContext('sessionInvalidations', context)),
    accountLock: async run => run(),
    forgetActive: async () => { await gate; },
    storageReady: true, refreshLeaseState: async () => {}, storageError: false,
  });
  runInContext(source.slice(start, end), context);
  context.clearSession(true);
  assert.equal(runInContext('sessionInvalidations', context), 1);
  assert.deepEqual(renders, [1], 'the immediate paint is a non-interactive pending state');
  release();
  for (let index = 0; index < 10; index++) await new Promise(resolve => setImmediate(resolve));
  assert.equal(runInContext('sessionInvalidations', context), 0);
  assert.deepEqual(renders, [1, 0], 'the final render repaints only after cleanup finishes');
});
