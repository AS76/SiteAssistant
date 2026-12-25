import test from 'node:test';
import assert from 'node:assert/strict';
import { attachmentProvenanceNeedsReview, createOfflineStore, overlayPending, scopeFor, registerSync, SYNC_TAG, taskLocationNeedsReview } from '../app/offline.mjs';
import { createApi, ApiError } from '../app/api.mjs';
import { offlineBannerState } from '../app/domain.mjs';
import { messages } from '../app/i18n.mjs';
import { mockIndexedDB, mockLocks } from './helpers/indexeddb.mjs';

const baseUrl = 'https://example.invalid';
const userId = 'synthetic-user';
const scope = scopeFor(baseUrl, userId);
const task = { siteId: 'synthetic-site', title: 'Synthetic task', assignee: 'Executor', reviewer: 'Verifier', status: 'todo' };
const diary = { siteId: task.siteId, date: '2026-01-02', shift: 'day', actual: 'Synthetic work' };
const provenance = { source: 'file', reason: 'Synthetic checking phase' };
const networkError = () => new ApiError('apiUnavailable');
async function fixture() {
  const indexedDB = mockIndexedDB(), locks = mockLocks();
  const store = createOfflineStore({ indexedDB, locks });
  await store.setMirror('active', { scope, baseUrl, session: { user: { id: userId } } });
  await store.setMirror(`state:${scope}`, { sites: [], tasks: [], diary: [], attachments: [] });
  const api = { baseUrl, me: async () => ({ user: { id: userId } }) };
  return { store, indexedDB, locks, api, replay: () => store.replayOps(api, { scope, userId }),
    enqueue: (op_type, payload, extra = {}) => store.enqueue({ op_type, payload, scope, ...extra }) };
}
async function seedLegacyAttachment(f, payload, { scope: opScope = scope, ...state } = {}) {
  const queued = await f.enqueue('create_attachment', { ...payload, provenance }, { scope: opScope });
  const legacy = { ...queued, payload, ...state };
  const db = await f.store.openDb();
  await new Promise((resolve, reject) => {
    const tx = db.transaction(['pending_ops'], 'readwrite');
    tx.oncomplete = resolve;
    tx.onabort = tx.onerror = () => reject(tx.error);
    tx.objectStore('pending_ops').put(legacy);
  });
  return legacy;
}

test('enqueue commits UUID/key once, FIFO survives connection reload and equal timestamps', async () => {
  const f = await fixture();
  const one = await f.enqueue('create_task', task, { created_at: '2026-01-01T00:00:00Z' });
  const two = await f.enqueue('create_diary', diary, { created_at: one.created_at });
  assert.match(one.id, /^[0-9a-f-]{36}$/); assert.equal(one.idempotency_key, one.id);
  assert.equal((await f.enqueue('create_task', task, { id: one.id })).id, one.id);
  const reloaded = createOfflineStore({ indexedDB: f.indexedDB, locks: f.locks });
  assert.deepEqual((await reloaded.listOps(scope)).map(op => op.id), [one.id, two.id]);
  const calls = [];
  f.api.createTask = async (payload, options) => { calls.push(['task', options.idempotencyKey]); return { ...payload, id: 'server-task' }; };
  f.api.createDiary = async (payload, options) => { calls.push(['diary', options.idempotencyKey]); return { ...payload, id: 'server-diary' }; };
  await reloaded.replayOps(f.api, { scope, userId });
  assert.deepEqual(calls, [['task', one.idempotency_key], ['diary', two.idempotency_key]]);
  assert.deepEqual(await reloaded.listOps(scope), []);
  assert.equal((await reloaded.getMirror(`state:${scope}`)).tasks[0].id, 'server-task');
  await reloaded.replayOps(f.api, { scope, userId }); assert.equal(calls.length, 2);
  assert.equal((await f.enqueue('create_task', task, { id: one.id })).status, 'confirmed');
  assert.deepEqual(await f.store.listOps(scope), []);
});

test('lost task response retries with the same key and creates no duplicate, preserving FIFO', async () => {
  const f = await fixture(), server = new Map(), keys = [];
  await f.enqueue('create_task', task); await f.enqueue('create_diary', diary);
  let first = true, diaryCalls = 0;
  f.api.createTask = async (payload, { idempotencyKey }) => {
    keys.push(idempotencyKey);
    if (!server.has(idempotencyKey)) server.set(idempotencyKey, { ...payload, id: 'server-id' });
    if (first) { first = false; throw networkError(); }
    return server.get(idempotencyKey);
  };
  f.api.createDiary = async payload => { diaryCalls++; return { ...payload, id: 'diary-id' }; };
  await f.replay(); assert.equal(diaryCalls, 0); assert.equal((await f.store.listOps(scope))[0].retries, 1);
  const reload = createOfflineStore({ indexedDB: f.indexedDB, locks: f.locks });
  await reload.replayOps(f.api, { scope, userId });
  assert.equal(server.size, 1); assert.equal(keys[0], keys[1]); assert.equal(diaryCalls, 1);
});

test('lost evidence upload response retries with the same attachment key and context', async () => {
  const f = await fixture(), server = new Map(), attempts = [];
  const location = { placeId: crypto.randomUUID(), assetId: crypto.randomUUID() };
  const queued = await f.enqueue('create_attachment', {
    site_id: task.siteId, entity_type: 'task', entity_id: 'server-task', filename: 'synthetic.png',
    blob: new Blob(['synthetic'], { type: 'image/png' }), provenance, location,
  });
  f.api.listAttachments = async () => assert.fail('An idempotent upload should retry without guessing from a file list.');
  f.api.createAttachment = async (payload, { idempotencyKey }) => {
    attempts.push({ idempotencyKey, provenance: payload.provenance, location: payload.location });
    if (!server.has(idempotencyKey)) {
      server.set(idempotencyKey, { ...payload, id: 'server-file' });
      throw networkError();
    }
    return server.get(idempotencyKey);
  };
  await f.replay();
  assert.equal((await f.store.listOps(scope))[0].status, 'pending');
  await f.replay();
  assert.deepEqual(attempts, Array.from({ length: 2 }, () => ({ idempotencyKey: queued.idempotency_key, provenance, location })));
  assert.equal(server.size, 1);
  assert.deepEqual(await f.store.listOps(scope), []);
  assert.equal((await f.store.getMirror(`state:${scope}`)).attachments[0].id, 'server-file');
});

test('SQLite: legacy uploads wait for user provenance and retry with intact bytes and one upload per attachment', async t => {
  const { openSqliteTestDb } = await import('./helpers/db.mjs');
  const { createServer } = await import('../server/http.mjs');
  const { createSite, createTask } = await import('../server/repository.mjs');
  const { authFixture, requestListener } = await import('./helpers/auth.mjs');
  const { MemoryObjectStorage } = await import('./helpers/object-storage.mjs');
  const { db, close } = await openSqliteTestDb();
  t.after(close);
  const storage = new MemoryObjectStorage();
  const site = await createSite(db, { code: 'SYN-OFFLINE', name: 'Example offline site' });
  const parent = await createTask(db, { siteId: site.id, title: task.title, executor: task.assignee, verifier: task.reviewer });
  const { users, cookies } = await authFixture(db, site);
  const userId = users.editor.id, scope = scopeFor(baseUrl, userId);
  const request = requestListener(createServer(db, { storage }));
  const keys = [];
  let loseNextUploadResponse = false;
  const api = createApi({ baseUrl, fresh: true, fetchImpl: async (url, options) => {
    const { pathname, search } = new URL(url);
    const body = options.body ? JSON.parse(options.body) : undefined;
    const key = options.headers?.['Idempotency-Key'];
    const upload = pathname === '/api/attachments' && options.method === 'POST';
    if (upload) keys.push(key);
    const response = await request(pathname + search, { method: options.method, body, cookie: cookies.editor,
      headers: key ? { 'idempotency-key': key } : {} });
    if (upload && response.status === 201 && loseNextUploadResponse) {
      loseNextUploadResponse = false;
      throw new Error('Synthetic lost upload response');
    }
    return Response.json(response.body, { status: response.status });
  } });
  const f = await fixture();
  await f.store.setMirror('active', { scope, baseUrl, session: { user: users.editor } });
  const blob = new Blob([Uint8Array.of(0, 128, 255)], { type: 'image/png' });
  const payload = { site_id: site.id, entity_type: 'task', entity_id: parent.id, filename: 'pending.png', blob };
  await assert.rejects(f.enqueue('create_attachment', payload, { scope }), /attachmentProvenanceRequired/);
  await assert.rejects(api.createAttachment(payload), { status: 400, code: 'ATTACHMENT_PROVENANCE_REQUIRED' });
  assert.deepEqual(await f.store.listOps(scope), []);
  keys.length = 0;
  const pending = await seedLegacyAttachment(f, payload, { scope });
  const failed = await seedLegacyAttachment(f, { ...payload, filename: 'failed.png' }, { scope,
    status: 'failed', retries: 1, before_ids: [], error: { status: 400, code: 'ATTACHMENT_PROVENANCE_REQUIRED' } });
  const store = createOfflineStore({ indexedDB: f.indexedDB, locks: f.locks });
  const replay = () => store.replayOps(api, { scope, userId });

  assert.deepEqual(await replay(), { confirmed: 0, failed: 0, pending: 0 });
  const retained = await store.listOps(scope);
  assert.deepEqual(retained.map(op => op.status), ['needs_provenance', 'needs_provenance']);
  assert.ok(retained.every(attachmentProvenanceNeedsReview));
  for (const op of retained) assert.deepEqual(await op.payload.blob.arrayBuffer(), await blob.arrayBuffer());
  assert.deepEqual(keys, []);
  assert.equal(storage.objects.size, 0);
  await assert.rejects(store.reviseAttachmentProvenance(scope, pending.id, { source: 'camera', reason: ' ' }), /attachmentProvenanceRequired/);
  await assert.rejects(store.reviseAttachmentProvenance('other-scope', pending.id, provenance), /attachmentProvenanceDraftChanged/);
  const camera = { source: 'camera', reason: 'Synthetic closeout' };
  await store.reviseAttachmentProvenance(scope, pending.id, camera);
  await store.reviseAttachmentProvenance(scope, failed.id, provenance);
  const revised = await store.listOps(scope);
  for (const [i, original] of [pending, failed].entries()) {
    assert.equal(revised[i].id, original.id);
    assert.equal(revised[i].sequence, original.sequence);
    assert.notEqual(revised[i].idempotency_key, original.idempotency_key);
    assert.deepEqual(await revised[i].payload.blob.arrayBuffer(), await blob.arrayBuffer());
  }
  await assert.rejects(store.reviseAttachmentProvenance(scope, pending.id, provenance), /attachmentProvenanceDraftChanged/);

  loseNextUploadResponse = true;
  assert.deepEqual(await replay(), { confirmed: 0, failed: 0, pending: 2 });
  const bytes = Buffer.from(await blob.arrayBuffer());
  assert.deepEqual(await (await store.listOps(scope))[0].payload.blob.arrayBuffer(), await blob.arrayBuffer());
  assert.deepEqual(await replay(), { confirmed: 2, failed: 0, pending: 0 });
  assert.deepEqual(await replay(), { confirmed: 0, failed: 0, pending: 0 });
  assert.deepEqual(await store.listOps(scope), []);
  assert.deepEqual(keys, [revised[0].idempotency_key, revised[0].idempotency_key, revised[1].idempotency_key]);
  const rows = await db.all('SELECT filename, provenance_source, provenance_reason FROM attachments ORDER BY filename');
  assert.deepEqual(rows.map(row => [row.filename, row.provenance_source, row.provenance_reason]), [
    ['failed.png', provenance.source, provenance.reason],
    ['pending.png', camera.source, camera.reason],
  ]);
  assert.equal(storage.objects.size, 2);
  for (const object of storage.objects.values()) assert.deepEqual(object.data, bytes);
});

test('a queued task can resolve an inactive place without losing the draft or its local identity', async () => {
  const f = await fixture();
  const draft = { ...task, area: 'Original  area', wbsId: 'synthetic-wbs',
    placeId: crypto.randomUUID(), assetId: crypto.randomUUID() };
  const initial = await f.enqueue('create_task', draft);
  const nextPlace = crypto.randomUUID(), calls = [];
  f.api.createTask = async (payload, { idempotencyKey }) => {
    calls.push({ payload, idempotencyKey });
    if (payload.placeId !== nextPlace) throw new ApiError('Place is archived', { status: 409, code: 'PLACE_ARCHIVED' });
    return { ...payload, id: 'server-task' };
  };
  await f.replay();
  const [failed] = await f.store.listOps(scope);
  assert.ok(taskLocationNeedsReview(failed));
  assert.deepEqual(failed.payload, draft);
  await f.replay();
  assert.equal(calls.length, 1);
  await assert.rejects(f.store.reviseTaskLocation('other-scope', initial.id, { placeId: nextPlace }), /taskLocationDraftChanged/);
  await f.store.reviseTaskLocation(scope, initial.id, { placeId: nextPlace });
  const [updated] = await f.store.listOps(scope);
  assert.equal(updated.id, initial.id);
  assert.equal(updated.entity_id, initial.entity_id);
  assert.equal(updated.sequence, initial.sequence);
  assert.notEqual(updated.idempotency_key, initial.idempotency_key);
  const { assetId: _assetId, ...expected } = { ...draft, placeId: nextPlace };
  assert.deepEqual(updated.payload, expected);
  await f.replay();
  assert.deepEqual(calls.map(call => call.idempotencyKey), [initial.idempotency_key, updated.idempotency_key]);
  assert.deepEqual(await f.store.listOps(scope), []);
  assert.equal((await f.store.confirmedCreation(scope, initial.entity_id)).id, 'server-task');
});

test('only the immediate diary submission delegates the slot to the server', async () => {
  const f = await fixture(), calls = [];
  await f.enqueue('create_diary', { ...diary, useServerDay: true });
  const current = await f.enqueue('create_diary', { ...diary, date: '2026-01-03', useServerDay: true });
  f.api.createDiary = async payload => {
    calls.push(payload);
    return { ...payload, date: payload.useServerDay ? '2026-01-04' : payload.date, id: payload.date };
  };

  await f.store.replayOps(f.api, { scope, userId, currentDiaryId: current.id });
  assert.deepEqual(calls.map(payload => [payload.date, payload.useServerDay ?? false]), [
    ['2026-01-02', false], ['2026-01-03', true],
  ]);
  assert.equal((await f.store.confirmedCreation(scope, current.entity_id)).date, '2026-01-04');
});

test('two tabs and a worker serialize replay and do not send an operation twice', async () => {
  const f = await fixture(); await f.enqueue('create_task', task);
  let calls = 0;
  f.api.createTask = async payload => { calls++; await new Promise(resolve => setImmediate(resolve)); return { ...payload, id: 'server-id' }; };
  const worker = createOfflineStore({ indexedDB: f.indexedDB, locks: f.locks });
  await Promise.all([f.replay(), f.replay(), worker.replayOps(f.api, { scope, userId })]);
  assert.equal(calls, 1);
});

test('transition 409 stays failed, keeps server status and is not automatically retried', async () => {
  const f = await fixture(); let calls = 0;
  const serverTask = { ...task, id: 'task-id', events: [] };
  await f.enqueue('transition_task', { task: serverTask, input: { to: 'in_progress', actor: 'Executor' } }, { entity_id: serverTask.id });
  f.api.getTask = async () => serverTask;
  f.api.transitionTask = async () => { calls++; throw new ApiError('Conflict', { status: 409, code: 'INVALID_TRANSITION' }); };
  await f.replay(); await f.replay();
  const ops = await f.store.listOps(scope);
  assert.equal(calls, 1); assert.equal(ops[0].status, 'failed'); assert.equal(ops[0].error.status, 409);
  const visible = overlayPending({ tasks: [serverTask] }, ops);
  assert.equal(visible.tasks[0].status, 'todo'); assert.equal(visible.tasks[0].syncStatus, 'failed');
  await f.store.removeOp(ops[0].id); assert.equal((await f.store.listOps(scope)).length, 0);
});

test('replay 403 retains the failed operation without retrying it or blocking later work', async () => {
  const f = await fixture();
  const denied = await f.enqueue('create_task', task);
  const later = await f.enqueue('create_diary', { ...diary, siteId: 'other-site' });
  const calls = [];
  f.api.createTask = async () => {
    calls.push('task');
    throw new ApiError('Forbidden', { status: 403, code: 'FORBIDDEN' });
  };
  f.api.createDiary = async payload => {
    calls.push('diary');
    return { ...payload, id: 'server-diary' };
  };

  assert.deepEqual(await f.replay(), { confirmed: 1, failed: 1, pending: 0 });
  const retained = { ...denied, retries: 1, status: 'failed', error: { status: 403, code: 'FORBIDDEN' } };
  const ops = await f.store.listOps(scope);
  assert.deepEqual(ops, [retained]);
  assert.equal(overlayPending({}, ops).tasks[0].syncStatus, 'failed');
  assert.equal((await f.store.confirmedCreation(scope, later.entity_id)).id, 'server-diary');

  assert.deepEqual(await f.replay(), { confirmed: 0, failed: 0, pending: 0 });
  assert.deepEqual(calls, ['task', 'diary']);
  assert.deepEqual(await f.store.listOps(scope), [retained]);
});

test('replay 404 for a removed parent retains the failed operation without retrying it or blocking later work', async () => {
  const f = await fixture();
  const blob = new Blob(['synthetic photo bytes'], { type: 'image/png' });
  const photo = await f.enqueue('create_attachment', {
    site_id: task.siteId, entity_type: 'task', entity_id: 'removed-task', filename: 'synthetic.png', blob, provenance,
  });
  const later = await f.enqueue('create_task', task);
  const calls = [];
  f.api.createAttachment = async () => {
    calls.push('upload');
    throw new ApiError('Parent not found', { status: 404, code: 'NOT_FOUND' });
  };
  f.api.createTask = async payload => {
    calls.push('task');
    return { ...payload, id: 'server-task' };
  };

  assert.deepEqual(await f.replay(), { confirmed: 1, failed: 1, pending: 0 });
  const retained = { ...photo, retries: 1, status: 'failed', error: { status: 404, code: 'NOT_FOUND' } };
  const ops = await f.store.listOps(scope);
  assert.deepEqual(ops, [retained]);
  assert.equal(await ops[0].payload.blob.text(), await blob.text());
  assert.equal(overlayPending({}, ops).attachments[0].syncStatus, 'failed');
  assert.equal((await f.store.confirmedCreation(scope, later.entity_id)).id, 'server-task');

  assert.deepEqual(await f.replay(), { confirmed: 0, failed: 0, pending: 0 });
  assert.deepEqual(calls, ['upload', 'task']);
  assert.deepEqual(await f.store.listOps(scope), [retained]);
});

test('blobs survive reload and dependent photo uses confirmed server entity ID', async () => {
  const f = await fixture(); const parent = await f.enqueue('create_task', task);
  const blob = new Blob(['synthetic photo bytes'], { type: 'image/png' });
  const photo = await f.enqueue('create_attachment', { site_id: task.siteId, entity_type: 'task', entity_id: parent.entity_id, filename: 'synthetic.png', blob, provenance });
  const reloaded = createOfflineStore({ indexedDB: f.indexedDB, locks: f.locks });
  assert.equal(await (await reloaded.listOps(scope))[1].payload.blob.text(), await blob.text());
  f.api.createTask = async () => ({ ...task, id: 'server-parent' });
  f.api.createAttachment = async (payload, options) => {
    assert.equal(payload.entity_id, 'server-parent'); assert.equal(options.idempotencyKey, photo.idempotency_key);
    assert.equal(await payload.blob.text(), await blob.text()); return { id: 'server-photo', entity_id: payload.entity_id };
  };
  await reloaded.replayOps(f.api, { scope, userId });
  assert.equal((await reloaded.listOps(scope)).length, 0);
});

test('LWW uses timestamps for unsent diary slots and preserves ID and FIFO position', async () => {
  const f = await fixture();
  const original = await f.enqueue('create_diary', diary, { created_at: '2026-01-02T10:00:00Z' });
  const newer = await f.enqueue('create_diary', { ...diary, actual: 'Latest synthetic note' }, { created_at: '2026-01-02T11:00:00Z' });
  await f.enqueue('create_diary', { ...diary, actual: 'Older note' }, { created_at: '2026-01-02T09:00:00Z' });
  const ops = await f.store.listOps(scope);
  assert.equal(ops.length, 1); assert.equal(newer.id, original.id); assert.equal(ops[0].payload.actual, 'Latest synthetic note');
});

test('lost diary response is reconciled by content without a second POST', async () => {
  const f = await fixture(); await f.enqueue('create_diary', diary); let calls = 0;
  f.api.createDiary = async () => { calls++; throw networkError(); };
  f.api.listDiary = async () => [{ ...diary, id: 'confirmed-diary' }];
  await f.replay(); assert.equal((await f.store.listOps(scope))[0].status, 'uncertain');
  await f.replay(); assert.equal(calls, 1); assert.deepEqual(await f.store.listOps(scope), []);
});

test('ambiguous non-idempotent response is flagged for review, never blindly duplicated', async () => {
  const f = await fixture(); await f.enqueue('create_diary', diary); let calls = 0;
  f.api.createDiary = async () => { calls++; throw networkError(); };
  f.api.listDiary = async () => [];
  await f.replay(); await f.replay(); await f.replay();
  assert.equal(calls, 1); const [op] = await f.store.listOps(scope);
  assert.equal(op.status, 'failed'); assert.equal(op.error.code, 'SYNC_UNCERTAIN');
});

test('auth expiry and account/API changes stop replay without losing queued work', async () => {
  const f = await fixture(); await f.enqueue('create_task', task);
  f.api.me = async () => { throw new ApiError('Login', { status: 401 }); };
  await assert.rejects(f.replay(), error => error.status === 401);
  f.api.me = async () => ({ user: { id: 'another-user' } });
  await assert.rejects(f.replay(), /offlineSessionChanged/);
  await f.store.setMirror('active', { scope: 'another-scope', baseUrl });
  await f.replay(); assert.equal((await f.store.listOps(scope)).length, 1);
  assert.deepEqual(await f.store.listOps('another-scope'), []);
});

test('failed parent prevents dependent uploads and does not block unrelated later work', async () => {
  const f = await fixture(); const parent = await f.enqueue('create_task', task);
  await f.enqueue('create_attachment', { entity_type: 'task', entity_id: parent.entity_id, provenance }); await f.enqueue('create_diary', diary);
  f.api.createTask = async () => { throw new ApiError('Forbidden', { status: 403 }); };
  f.api.createDiary = async () => ({ ...diary, id: 'server-diary' });
  await f.replay(); const ops = await f.store.listOps(scope);
  assert.equal(ops.length, 2); assert.equal(ops[1].error.code, 'SYNC_DEPENDENCY_FAILED');
});

test('transaction failure rejects enqueue and never shows an uncommitted entity', async () => {
  const f = await fixture(); f.indexedDB.abortNextCommit();
  await assert.rejects(f.enqueue('create_task', task), /QuotaExceededError/);
  assert.equal((await f.store.listOps(scope)).length, 0);
  assert.equal(overlayPending({ tasks: [] }, []).tasks.length, 0);
});

test('queue overlay is repeatable and preserves authoritative states, nulls and pending labels', async () => {
  const f = await fixture(); await f.enqueue('create_task', { ...task, due: null }); await f.enqueue('create_diary', diary);
  const ops = await f.store.listOps(scope); const state = { tasks: [], diary: [] };
  const first = overlayPending(state, ops), second = overlayPending(first, ops);
  assert.deepEqual(first, second); assert.equal(state.tasks.length, 0); assert.equal(second.tasks[0].due, null);
  assert.equal(second.tasks[0].syncStatus, 'pending'); assert.equal(second.diary[0].syncStatus, 'pending');
  assert.equal(overlayPending(second, []).tasks.length, 0);
});

test('API forwards stable keys on all four operations and encodes blob bytes only at upload', async () => {
  const calls = [];
  const api = createApi({ baseUrl, fresh: true, fetchImpl: async (url, input) => { calls.push({ url, ...input }); return Response.json({ id: 'server-id' }); } });
  const options = { idempotencyKey: 'synthetic-operation-key' };
  await api.createTask(task, options); await api.createDiary(diary, options);
  await api.transitionTask({ ...task, id: 'server-id' }, { actor: 'Executor', to: 'in_progress' }, options);
  await api.createAttachment({ entity_type: 'task', entity_id: 'server-id', filename: 'synthetic.png', blob: new Blob(['synthetic'], { type: 'image/png' }) }, options);
  for (const call of calls) { assert.equal(call.headers['Idempotency-Key'], options.idempotencyKey); assert.equal(call.credentials, 'include'); }
  assert.equal(JSON.parse(calls[3].body).data_base64, btoa('synthetic'));
  await api.me(); assert.equal(calls[4].cache, 'reload');
});

test('Background Sync registration has an optional unsupported/denied fallback', async () => {
  let tag; await registerSync({ sync: { register: async value => { tag = value; } } }); assert.equal(tag, SYNC_TAG);
  await registerSync({}); await registerSync({ sync: { register: async () => { throw new Error('Denied'); } } });
});

test('offline queue shows a provenance form and routes retry for pending and failed legacy uploads in IT and EN', async () => {
  const { readFile } = await import('node:fs/promises');
  const { runInNewContext } = await import('node:vm');
  const source = await readFile(new URL('../app/app.mjs', import.meta.url), 'utf8');
  function fragment(start, end) {
    const from = source.indexOf(start), to = source.indexOf(end, from);
    assert.ok(from >= 0 && to > from, start);
    return source.slice(from, to);
  }
  const queued = (status, id) => ({ id, status, op_type: 'create_attachment', payload: { entity_type: 'task', filename: `${id}.png` } });
  const pending = queued('pending', 'legacy-pending');
  const failed = { ...queued('failed', 'legacy-failed'), error: { code: 'ATTACHMENT_PROVENANCE_REQUIRED' } };
  const current = queued('pending', 'with-provenance');
  current.payload.provenance = provenance;
  for (const language of ['it', 'en']) {
    const banner = {}, calls = [];
    let submitForm;
    const context = {
      offlineBannerState, attachmentProvenanceNeedsReview, taskLocationNeedsReview,
      offline: true, storageError: false, swUnavailable: false, offlineScope: scope, swRegistration: {}, syncRun: null,
      session: { user: { name: 'Test' } },
      pendingOps: [pending, failed, current], $: () => banner,
      t(key) { assert.ok(Object.hasOwn(messages[language], key), key); return messages[language][key]; },
      document: { addEventListener(type, handler) { assert.equal(type, 'submit'); submitForm = handler; } },
      reviseAttachmentProvenance: (scope, id, { source, reason }) => calls.push(['revise', scope, id, { source, reason }]),
      refreshPending: () => calls.push(['refresh']), render: () => calls.push(['render']),
      registerSync: () => calls.push(['register']), syncQueue: () => calls.push(['sync']), formError: (_form, error) => assert.fail(error),
    };
    runInNewContext([
      fragment('const esc =', 'let session ='), fragment('const button =', 'const assignmentKind ='),
      fragment('function offlineOperationError(', 'function rememberTask('),
      fragment("document.addEventListener('submit',", "$('#modal').addEventListener('cancel'"),
      'renderOffline();',
    ].join('\n'), context);
    assert.equal(banner.hidden, false);
    const forms = [...banner.innerHTML.matchAll(/<form data-offline-attachment-id="([^"]+)">([\s\S]*?)<\/form>/g)];
    assert.deepEqual(forms.map(([, id]) => id), [pending.id, failed.id]);
    for (const [, , html] of forms) {
      assert.match(html, /<select name="source" required>\s*<option value="">/);
      assert.match(html, /<textarea name="reason"[^>]*required>/);
      assert.match(html, /<button type="submit">/);
      for (const key of ['attachmentEvidenceSource', 'attachmentProvenanceReason', 'attachmentSourceChoose',
        'attachmentSourceFile', 'attachmentSourceCamera', 'retry']) assert.ok(html.includes(messages[language][key]));
    }
    assert.doesNotMatch(banner.innerHTML, /data-command="discard-op"/);
    assert.doesNotMatch(banner.innerHTML, /with-provenance\.png/);
    const submit = { disabled: false };
    const form = { dataset: { offlineAttachmentId: failed.id }, elements: { source: { value: provenance.source }, reason: { value: provenance.reason } },
      querySelector: selector => { assert.equal(selector, '[type=submit]'); return submit; } };
    await submitForm({ target: form, preventDefault: () => calls.push(['prevent']) });
    assert.deepEqual(calls, [['prevent'], ['revise', scope, failed.id, provenance], ['refresh'], ['render'], ['register'], ['sync']]);
    assert.equal(submit.disabled, false);
  }
});

test('lost photo response reconciles checksum and excludes files present before this upload', async () => {
  const f = await fixture(); const blob = new Blob(['synthetic'], { type: 'image/png' });
  const digest = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', await blob.arrayBuffer())), byte => byte.toString(16).padStart(2, '0')).join('');
  const original = { id: 'old-file', filename: 'synthetic.png', content_sha256: digest, size: blob.size };
  const files = [original, { ...original, id: 'new-file' }];
  await seedLegacyAttachment(f, { site_id: task.siteId, entity_type: 'task', entity_id: 'server-task', filename: original.filename, blob },
    { status: 'uncertain', retries: 1, before_ids: [original.id] });
  f.api.listAttachments = async () => files;
  f.api.createAttachment = async () => assert.fail('The already uploaded legacy file should be reconciled.');
  assert.deepEqual(await f.replay(), { confirmed: 1, failed: 0, pending: 0 });
  assert.deepEqual(await f.store.listOps(scope), []);
  assert.equal((await f.store.getMirror(`state:${scope}`)).attachments[0].id, 'new-file');
});

test('lost transition response is reconciled by a new matching event without executing it again', async () => {
  const f = await fixture(); const events = []; let calls = 0;
  const record = { ...task, id: 'server-task', events };
  await f.enqueue('transition_task', { task: record, input: { actor: 'Executor', to: 'in_progress', note: 'Synthetic note' } }, { entity_id: record.id });
  f.api.getTask = async () => ({ ...record, status: events.length ? 'in_progress' : 'todo' });
  f.api.transitionTask = async () => { calls++; events.push({ id: 'event-id', from_status: 'todo', to_status: 'in_progress', actor: 'Executor', note: 'Synthetic note' }); throw networkError(); };
  await f.replay(); await f.replay();
  assert.equal(calls, 1); assert.deepEqual(await f.store.listOps(scope), []);
});

test('confirmation transaction failure preserves task and key for crash-safe acknowledgement', async () => {
  const f = await fixture(); let calls = 0;
  const op = await f.enqueue('create_task', task);
  f.api.createTask = async (payload, options) => {
    assert.equal(options.idempotencyKey, op.idempotency_key);
    if (++calls === 1) f.indexedDB.abortNextCommit();
    return { ...payload, id: 'one-server-task' };
  };
  await f.replay(); assert.equal((await f.store.listOps(scope)).length, 1);
  assert.equal((await f.store.getMirror(`state:${scope}`)).tasks.length, 0);
  await f.replay(); assert.equal((await f.store.getMirror(`state:${scope}`)).tasks.length, 1);
  assert.equal((await f.store.listOps(scope)).length, 0);
});

// Execute the worker with browser primitives and controlled cache/network objects.
// This checks behavior without a socket; the browser flow exercises real installation.
async function workerFixture() {
  const { readFile } = await import('node:fs/promises');
  const { runInNewContext } = await import('node:vm');
  const listeners = {}, buckets = new Map(), notices = [];
  const state = { active: { scope, baseUrl, session: { user: { id: userId } }, privacyNotice: { version: '1.0-synthetic', changeClass: 'editorial', summary: '', requiresAck: false, acknowledged: true } }, network: async () => Response.json({ version: 1 }), replay: async () => ({ pending: 0 }) };
  const caches = {
    async keys() { return [...buckets.keys()]; },
    async delete(key) { return buckets.delete(key); },
    async open(key) {
      if (!buckets.has(key)) buckets.set(key, new Map());
      const entries = buckets.get(key), url = request => typeof request === 'string' ? request : request.url;
      return {
        async addAll(urls) { for (const url of urls) entries.set(url, new Response('synthetic shell')); },
        async match(request) { return entries.get(url(request))?.clone(); },
        async put(request, response) { entries.set(url(request), response.clone()); },
        async delete(request) { return entries.delete(url(request)); },
      };
    },
  };
  const source = (await readFile(new URL('../app/sw.js', import.meta.url), 'utf8')).replace(/^import .*;\n/gm, '');
  runInNewContext(source, {
    self: { location: { origin: baseUrl }, registration: { scope: `${baseUrl}/` }, addEventListener: (event, handler) => { listeners[event] = handler; }, skipWaiting: async () => { state.skipWaiting = true; }, clients: { claim: async () => {}, matchAll: async () => [{ postMessage: message => notices.push(message) }] } },
    caches, URL, fetch: request => state.network(request), getMirror: async () => state.active,
    createApi: () => ({}), replayOps: (...args) => state.replay(...args), SYNC_TAG,
  });
  async function dispatch(type, props = {}) {
    const waits = []; let response;
    listeners[type]({ ...props, waitUntil: promise => waits.push(promise), respondWith: promise => { response = promise; } });
    const result = await response;
    await Promise.all(waits);
    return result;
  }
  return { state, caches, notices, dispatch, buckets };
}

test('worker precaches the shell and serves navigation and modules with the network down', async () => {
  const f = await workerFixture(); await f.dispatch('install'); await f.dispatch('activate');
  assert.equal(f.state.skipWaiting, true);
  f.state.network = async () => { throw networkError(); };
  for (const path of ['/app.mjs', '/offline.mjs', '/storage-manifest.mjs', '/manifest.webmanifest']) {
    assert.equal(await (await f.dispatch('fetch', { request: new Request(`${baseUrl}${path}`) })).text(), 'synthetic shell');
  }
  assert.equal(await (await f.dispatch('fetch', { request: { method: 'GET', url: `${baseUrl}/`, mode: 'navigate' } })).text(), 'synthetic shell');
});

test('worker GET cache is stale-while-revalidate, scoped, and explicit refresh bypasses it', async () => {
  const f = await workerFixture(), request = new Request(`${baseUrl}/api/tasks`);
  assert.equal((await (await f.dispatch('fetch', { request })).json()).version, 1);
  f.state.network = async () => Response.json({ version: 2 });
  assert.equal((await (await f.dispatch('fetch', { request })).json()).version, 1);
  assert.equal((await (await f.dispatch('fetch', { request })).json()).version, 2);
  f.state.network = async () => { throw networkError(); };
  assert.equal((await (await f.dispatch('fetch', { request })).json()).version, 2);
  await assert.rejects(f.dispatch('fetch', { request: new Request(request, { cache: 'reload' }) }));
  f.state.active = { ...f.state.active, scope: 'another-user' };
  await assert.rejects(f.dispatch('fetch', { request }));
});

test('worker excludes auth, POST, registry assignment history, binary and unrelated origins and evicts authorization errors', async () => {
  const f = await workerFixture();
  const request = new Request(`${baseUrl}/api/tasks`);
  await f.dispatch('fetch', { request });
  f.state.network = async () => Response.json({ error: 'Forbidden', code: 'MODULE_FORBIDDEN' }, { status: 403 });
  assert.equal((await f.dispatch('fetch', { request: new Request(request, { cache: 'reload' }) })).status, 403);
  assert.equal(f.notices[0].type, 'offline-access-denied');
  assert.equal(f.notices[0].code, 'MODULE_FORBIDDEN');
  // F-22: a revoked membership answers 404 SITE_NOT_FOUND — a denial as well.
  f.state.network = async () => Response.json({ error: 'Site not found', code: 'SITE_NOT_FOUND' }, { status: 404 });
  const revoked = await f.dispatch('fetch', { request: new Request(request, { cache: 'reload' }) });
  assert.equal(revoked.status, 404);
  assert.equal(f.notices.at(-1).type, 'offline-access-denied');
  assert.equal(f.notices.at(-1).status, 404);
  assert.equal(f.notices.at(-1).code, 'SITE_NOT_FOUND');
  const networkOnly = [`${baseUrl}/api/auth/me`, `${baseUrl}/api/auth/reset`, `${baseUrl}/api/auth/activate/context`, `${baseUrl}/api/attachments/file`,
    `${baseUrl}/api/tasks/task-id?include=assignment_history`, 'https://other.invalid/api/tasks'];
  for (const url of networkOnly) await f.dispatch('fetch', { request: new Request(url) });
  assert.equal(await f.dispatch('fetch', { request: new Request(request, { method: 'POST' }) }), undefined);
  f.state.network = async () => { throw networkError(); };
  for (const url of [request.url, ...networkOnly]) await assert.rejects(f.dispatch('fetch', { request: new Request(url) }));
});

test('worker Background Sync replays without a page and rejects transient work for browser retry', async () => {
  const f = await workerFixture(); let calls = 0;
  f.state.replay = async (api, options) => { calls++; assert.equal(options.scope, scope); return { pending: 0 }; };
  await f.dispatch('sync', { tag: SYNC_TAG }); assert.equal(calls, 1); assert.equal(f.notices[0].type, 'offline-synced');
  f.state.replay = async () => ({ pending: 1 });
  await assert.rejects(f.dispatch('sync', { tag: SYNC_TAG }), /connectivity/);
  f.state.active = null; await f.dispatch('sync', { tag: SYNC_TAG });
});

test('purging a scope removes its mirror, pending operations and receipts while preserving another account', async () => {
  const { store, replay, api, enqueue } = await fixture();
  const other = scopeFor(baseUrl, 'other-user');
  api.createTask = async () => ({ id: 'confirmed-task' });
  const confirmed = await enqueue('create_task', task);
  await replay();
  await enqueue('create_diary', diary);
  await store.setMirror(`state:${other}`, { tasks: [] });
  await store.enqueue({ scope: other, op_type: 'create_task', payload: task });
  await store.withSyncLock(() => store.purgeScope(scope, 'logout:test'));
  assert.equal(await store.getMirror('active'), undefined);
  assert.equal(await store.getMirror(`state:${scope}`), undefined);
  assert.equal(await store.getMirror('logout:test'), true);
  assert.equal(await store.confirmedCreation(scope, confirmed.entity_id), undefined);
  assert.deepEqual(await store.listOps(scope), []);
  assert.equal((await store.listOps(other)).length, 1);
  assert.deepEqual(await store.getMirror(`state:${other}`), { tasks: [] });
  await assert.rejects(() => store.enqueue({ scope, op_type: 'create_task', payload: task }, { requireActive: true }), /authRequired/);
});

test('quarantining a scope removes rendered state but preserves pending operations', async () => {
  const { store, enqueue } = await fixture();
  const other = scopeFor(baseUrl, 'other-user');
  await enqueue('create_diary', diary);
  await store.setMirror(`state:${scope}`, { tasks: [] });
  await store.setMirror(`state:${other}`, { tasks: [{ id: 'other' }] });
  const otherOp = await store.enqueue({ scope: other, op_type: 'create_task', payload: task });
  await store.quarantineScope(scope);
  assert.equal(await store.getMirror(`state:${scope}`), undefined);
  assert.deepEqual((await store.listOps(scope)).map(op => op.op_type), ['create_diary']);
  assert.deepEqual(await store.getMirror(`state:${other}`), { tasks: [{ id: 'other' }] });
  assert.deepEqual(await store.listOps(other), [otherOp]);
});

test('restart preserves a pending operation and replays it exactly once', async () => {
  const { api, enqueue, indexedDB, locks } = await fixture();
  const pending = await enqueue('create_task', task);
  const reloaded = createOfflineStore({ indexedDB, locks });
  const ops = await reloaded.listOps(scope);
  assert.deepEqual(ops, [pending]);
  assert.equal(ops[0].status, 'pending');
  const keys = [];
  api.createTask = async (payload, { idempotencyKey }) => {
    keys.push(idempotencyKey);
    return { ...payload, id: 'server-task' };
  };

  assert.deepEqual(await reloaded.replayOps(api, { scope, userId }), { confirmed: 1, failed: 0, pending: 0 });
  assert.deepEqual(await reloaded.listOps(scope), []);
  assert.deepEqual(await reloaded.replayOps(api, { scope, userId }), { confirmed: 0, failed: 0, pending: 0 });
  assert.deepEqual(keys, [pending.idempotency_key]);
});

test('restart keeps operations quarantined while their scope is inactive', async () => {
  const { api, store, enqueue, indexedDB, locks } = await fixture();
  const queued = [await enqueue('create_task', task), await enqueue('create_diary', diary)];
  await store.quarantineScope(scope);
  await store.setMirror('active', null);

  const reloaded = createOfflineStore({ indexedDB, locks });
  assert.equal(await reloaded.getMirror('active'), null);
  assert.equal(await reloaded.getMirror(`state:${scope}`), undefined);
  assert.deepEqual(await reloaded.listOps(scope), queued);
  let sessionChecks = 0;
  api.me = async () => {
    sessionChecks++;
    return { user: { id: userId } };
  };

  assert.deepEqual(await reloaded.replayOps(api, { scope, userId }), { confirmed: 0, failed: 0, pending: 0 });
  assert.equal(sessionChecks, 0);
  assert.deepEqual(await reloaded.listOps(scope), queued);
});

test('restart with an empty quarantined queue leaves the queue empty and another scope can replay', async () => {
  const { store, enqueue, indexedDB, locks } = await fixture();
  const discarded = await enqueue('create_task', task);
  await store.quarantineScope(scope);
  await store.setMirror('active', null);
  await store.removeOp(discarded.id);

  const otherUserId = 'other-user';
  const other = scopeFor(baseUrl, otherUserId);
  const otherOp = await store.enqueue({ scope: other, op_type: 'create_task', payload: { ...task, siteId: 'other-site' } });
  const reloaded = createOfflineStore({ indexedDB, locks });
  assert.equal(await reloaded.getMirror('active'), null);
  assert.equal(await reloaded.getMirror(`state:${scope}`), undefined);
  assert.deepEqual(await reloaded.listOps(scope), []);
  assert.deepEqual(await reloaded.listOps(other), [otherOp]);

  const session = { user: { id: otherUserId } };
  const keys = [];
  const api = {
    baseUrl,
    me: async () => session,
    createTask: async (payload, { idempotencyKey }) => {
      keys.push(idempotencyKey);
      return { ...payload, id: 'other-server-task' };
    },
  };
  await reloaded.setMirror('active', { scope: other, baseUrl, session });
  assert.deepEqual(await reloaded.replayOps(api, { scope: other, userId: otherUserId }), { confirmed: 1, failed: 0, pending: 0 });
  assert.deepEqual(keys, [otherOp.idempotency_key]);
  assert.deepEqual(await reloaded.listOps(), []);
});

test('purging a scope with an empty queue removes its mirror, receipt and active record', async () => {
  const { store, replay, api, enqueue } = await fixture();
  api.createTask = async () => ({ id: 'confirmed-task' });
  const confirmed = await enqueue('create_task', task);
  await replay();
  assert.deepEqual(await store.listOps(scope), []);
  assert.ok(await store.confirmedCreation(scope, confirmed.entity_id));

  await store.purgeScope(scope);

  assert.equal(await store.getMirror('active'), undefined);
  assert.equal(await store.getMirror(`state:${scope}`), undefined);
  assert.equal(await store.confirmedCreation(scope, confirmed.entity_id), undefined);
  assert.deepEqual(await store.listOps(scope), []);
});
