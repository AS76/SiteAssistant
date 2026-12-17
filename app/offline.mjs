// Browser data is scoped to the API and signed-in user; it is never authentication.
export const SYNC_TAG = 'siteassistant-pending-ops';
export const DB_NAME = 'siteassistant-offline-v1';
// Declared once: the browser storage manifest and its tests check the object
// stores created by the upgrade against this list.
export const DB_STORES = ['pending_ops', 'mirror', 'mappings'];
// Bounded quarantine lease (H2.1 T8b): unsynchronised work quarantined on the
// device is retained for at most this long unless the original identity signs
// back in or the user discards it explicitly. Expiry is enforced only when the
// application opens the offline store on the device; it is never a server
// action and never a remote wipe. Injectable through createOfflineStore so
// tests use short deterministic leases instead of waiting on real time.
export const QUARANTINE_LEASE_MS = 30 * 24 * 60 * 60 * 1000;
// Legacy quarantined scopes written before the lease existed carry no expiry.
// Their lease is initialised from the newest valid stored operation time when it
// can be read, otherwise from this bounded migration date. The initial pass
// never expires a legacy scope: if the computed expiry has already elapsed by
// the first upgrade/maintenance run, that first open grants one final lease
// window instead of destroying the queued work; normal expiry applies after
// that marker has been written.
export const LEGACY_LEASE_MIGRATION_EPOCH = '2026-12-15T00:00:00Z';
export const scopeFor = (baseUrl, userId, demoSandbox = false) =>
  JSON.stringify(demoSandbox ? [baseUrl, userId, 'demo'] : [baseUrl, userId]);
const types = ['create_task', 'transition_task', 'create_diary', 'create_attachment'];
const collection = type => ({ create_task: 'tasks', transition_task: 'tasks', create_diary: 'diary', create_attachment: 'attachments' })[type];
const failed = code => Object.assign(new Error(code), { code, status: 409 });
const taskLocationConflicts = new Set(['PLACE_ARCHIVED', 'REFERENCE_NOT_FOUND', 'CROSS_SITE_REFERENCE', 'TASK_LOCATION_ASSET_INACTIVE']);
export const taskLocationNeedsReview = op => op?.op_type === 'create_task' && op.status === 'failed' &&
  op.payload.placeId && taskLocationConflicts.has(op.error?.code);
const evidenceEntityTypes = new Set(['task', 'diary', 'site', 'deviation']);
const isEvidenceUpload = op => op?.op_type === 'create_attachment' && evidenceEntityTypes.has(op.payload?.entity_type);
export const attachmentProvenanceNeedsReview = op => isEvidenceUpload(op) && !op.payload.provenance;
export const canReplayOp = op => op.status !== 'failed' && op.status !== 'needs_provenance';
const mayHaveUploaded = op => Array.isArray(op.before_ids) &&
  (['sending', 'uncertain', 'needs_provenance'].includes(op.status) || op.error?.code === 'SYNC_UNCERTAIN');

export function createOfflineStore({ indexedDB = globalThis.indexedDB, name = DB_NAME, locks = globalThis.navigator?.locks, leaseMs = QUARANTINE_LEASE_MS, now = Date.now } = {}) {
  let opening;
  function openDb() {
    if (!opening) opening = new Promise((resolve, reject) => {
      if (!indexedDB) return reject(new Error('offlineStorageUnavailable'));
      const request = indexedDB.open(name, 1);
      request.onupgradeneeded = () => {
        for (const store of DB_STORES) request.result.createObjectStore(store, { keyPath: 'id' });
      };
      request.onsuccess = () => { request.result.onversionchange = () => { request.result.close(); opening = null; }; resolve(request.result); };
      request.onerror = () => { opening = null; reject(request.error); };
      request.onblocked = () => reject(new Error('offlineStorageUnavailable'));
    });
    return opening;
  }
  // Resolve only on transaction commit, including quota/abort failures after a request succeeds.
  async function transaction(stores, mode, run) {
    const db = await openDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(stores, mode);
      let result;
      tx.oncomplete = () => resolve(result);
      tx.onabort = tx.onerror = () => reject(tx.error || new Error('offlineStorageUnavailable'));
      try { run(tx, value => { result = value; }); }
      catch (error) { tx.abort(); reject(error); }
    });
  }
  const read = (store, id) => transaction([store], 'readonly', (tx, done) => {
    const request = tx.objectStore(store).get(id); request.onsuccess = () => done(request.result);
  });
  const put = (store, row) => transaction([store], 'readwrite', tx => tx.objectStore(store).put(row));
  const getMirror = async id => (await read('mirror', id))?.value;
  const setMirror = (id, value) => put('mirror', { id, value });
  // Row in the mirror store that bounds the quarantine of one scope. The stores
  // themselves stay unchanged, so no IndexedDB version change is needed.
  const quarantineKey = scope => `quarantine:${scope}`;
  const purgeScope = (scope, logoutKey) => transaction(['mirror', 'pending_ops', 'mappings'], 'readwrite', tx => {
    const mirror = tx.objectStore('mirror');
    const active = mirror.get('active');
    active.onsuccess = () => {
      if (active.result?.value?.scope === scope) mirror.delete('active');
    };
    if (logoutKey) mirror.put({ id: logoutKey, value: true });
    if (!scope) return;
    mirror.delete(`state:${scope}`);
    mirror.delete(quarantineKey(scope));
    for (const [name, belongs] of [['pending_ops', row => row.scope === scope], ['mappings', row => row.id.startsWith(`${scope}:`)]]) {
      const store = tx.objectStore(name), request = store.getAll();
      request.onsuccess = () => { for (const row of request.result.filter(belongs)) store.delete(row.id); };
    }
  });
  // Keep unsynchronised operations quarantined under their original scope. The
  // mirror state and rendered data are removed, but the queue is not silently lost:
  // it is bounded by a lease so abandoned work does not stay on the device forever.
  const quarantineScope = scope => transaction(['mirror'], 'readwrite', tx => {
    const mirror = tx.objectStore('mirror');
    if (!scope) return;
    mirror.delete(`state:${scope}`);
    mirror.put({ id: quarantineKey(scope), value: { scope, expiresAt: now() + leaseMs } });
  });
  // Explicit, user-initiated discard of a quarantined scope. Revalidate inside
  // the same readwrite transaction: a stale lock-screen discard must not delete
  // a scope another tab has just reactivated, and a missing or mismatched marker
  // is a no-op. The active pointer is never modified.
  const discardQuarantine = scope => {
    if (!scope) return Promise.resolve(false);
    return transaction(['mirror', 'pending_ops', 'mappings'], 'readwrite', (tx, done) => {
      const mirror = tx.objectStore('mirror');
      let activeChecked = false, markerChecked = false, discard = true;
      const decide = () => {
        if (!activeChecked || !markerChecked) return;
        if (!discard) return done(false);
        mirror.delete(`state:${scope}`);
        mirror.delete(quarantineKey(scope));
        for (const [name, belongs] of [['pending_ops', row => row.scope === scope], ['mappings', row => row.id.startsWith(`${scope}:`)]]) {
          const store = tx.objectStore(name), request = store.getAll();
          request.onsuccess = () => { for (const row of request.result.filter(belongs)) store.delete(row.id); };
        }
        done(true);
      };
      const active = mirror.get('active');
      active.onsuccess = () => {
        if (active.result?.value?.scope === scope) discard = false;
        activeChecked = true;
        decide();
      };
      const marker = mirror.get(quarantineKey(scope));
      marker.onsuccess = () => {
        if (!marker.result?.value || marker.result.value.scope !== scope) discard = false;
        markerChecked = true;
        decide();
      };
    });
  };
  // A verified sign-in of the original identity ends the quarantine for that
  // scope: the queued work becomes the active queue again and the lease stops.
  const clearQuarantine = scope => transaction(['mirror'], 'readwrite', tx => {
    if (scope) tx.objectStore('mirror').delete(quarantineKey(scope));
  });
  const getQuarantineStatus = async scope => {
    const marker = await read('mirror', quarantineKey(scope));
    if (!marker?.value || marker.value.scope !== scope) return null;
    return { ...marker.value, remainingMs: Math.max(0, marker.value.expiresAt - now()), leaseMs };
  };
  // Every non-active quarantined scope with a valid marker, so the login and
  // lock screens can expose lease controls even when no device lock is stored.
  const listQuarantineStatuses = () => transaction(['mirror'], 'readonly', (tx, done) => {
    const request = tx.objectStore('mirror').getAll();
    request.onsuccess = () => {
      const rows = request.result;
      const active = rows.find(row => row.id === 'active')?.value;
      const nowMs = now();
      const entries = [];
      for (const row of rows) {
        if (typeof row.id !== 'string' || !row.id.startsWith('quarantine:')) continue;
        const scope = row.id.slice('quarantine:'.length);
        const marker = row.value;
        if (!marker || marker.scope !== scope || active?.scope === scope) continue;
        entries.push({ scope, expiresAt: marker.expiresAt, remainingMs: Math.max(0, marker.expiresAt - nowMs), leaseMs });
      }
      entries.sort((a, b) => a.scope < b.scope ? -1 : a.scope > b.scope ? 1 : 0);
      done(entries);
    };
  });
  // Delete everything one expired quarantined scope owns. The active pointer is
  // removed only when it refers to this exact scope: another account's session
  // pointer, another scope's queue, mirror, mappings and markers stay untouched.
  const evictQuarantinedScope = (scope, nowMs) => transaction(['mirror', 'pending_ops', 'mappings'], 'readwrite', (tx, done) => {
    const mirror = tx.objectStore('mirror');
    if (!scope) return done(false);
    let activeChecked = false, markerChecked = false, evict = true;
    const decide = () => {
      if (!activeChecked || !markerChecked) return;
      if (!evict) return done(false);
      mirror.delete(`state:${scope}`);
      mirror.delete(quarantineKey(scope));
      for (const [name, belongs] of [['pending_ops', row => row.scope === scope], ['mappings', row => row.id.startsWith(`${scope}:`)]]) {
        const store = tx.objectStore(name), request = store.getAll();
        request.onsuccess = () => { for (const row of request.result.filter(belongs)) store.delete(row.id); };
      }
      done(true);
    };
    const active = mirror.get('active');
    active.onsuccess = () => {
      if (active.result?.value?.scope === scope) evict = false;
      activeChecked = true;
      decide();
    };
    const marker = mirror.get(quarantineKey(scope));
    marker.onsuccess = () => {
      if (!marker.result?.value || marker.result.value.scope !== scope || marker.result.value.expiresAt > nowMs) evict = false;
      markerChecked = true;
      decide();
    };
  });
  // Boot/lifecycle maintenance. Runs only when the application opens the offline
  // store; never promised to run on a device the browser is not running on.
  //  - scopes quarantined before the lease existed get a marker initialised from
  //    their newest valid stored operation time, else the bounded migration date;
  //    if the computed expiry has already elapsed, the first open grants one
  //    final lease window from now, and they are never expired in the same pass
  //    that initialises them;
  //  - scopes whose marker is out of date are evicted, including their active
  //    pointer only when that pointer refers to the exact scope.
  // The currently active scope is a live session, not a quarantine, and is
  // never evicted here.
  async function runQuarantineMaintenance(nowMs = now()) {
    // Serialize the entire read/decide/evict pass with account and sync
    // mutations, so a concurrent sign-in cannot reactivate a scope between the
    // read and the eviction. Without Web Locks keep the store usable.
    const run = async () => {
      const migrated = [], expired = [];
      const rows = await transaction(['pending_ops'], 'readonly', (tx, done) => {
        const request = tx.objectStore('pending_ops').getAll();
        request.onsuccess = () => done(request.result);
      });
      const active = await getMirror('active');
      for (const scope of [...new Set(rows.map(op => op.scope))]) {
        if (active?.scope === scope) continue;
        const marker = await read('mirror', quarantineKey(scope));
        if (!marker?.value || marker.value.scope !== scope) {
          const bases = rows.filter(op => op.scope === scope).map(op => Date.parse(op.created_at)).filter(Number.isFinite);
          const base = bases.length ? Math.max(...bases) : Date.parse(LEGACY_LEASE_MIGRATION_EPOCH);
          const candidate = base + leaseMs;
          await put('mirror', { id: quarantineKey(scope), value: { scope, expiresAt: candidate > nowMs ? candidate : nowMs + leaseMs, legacy: true } });
          migrated.push(scope);
          continue;
        }
        if (marker.value.expiresAt <= nowMs && await evictQuarantinedScope(scope, nowMs)) {
          expired.push(scope);
        }
      }
      return { migrated, expired };
    };
    return locks ? withSyncLock(run) : run();
  }
  const listOps = (scope) => transaction(['pending_ops'], 'readonly', (tx, done) => {
    const request = tx.objectStore('pending_ops').getAll();
    request.onsuccess = () => done(request.result.filter(op => scope === undefined || op.scope === scope).sort((a, b) => a.sequence - b.sequence));
  });
  const removeOp = id => transaction(['pending_ops'], 'readwrite', tx => tx.objectStore('pending_ops').delete(id));
  function withSyncLock(run) {
    if (!locks) return Promise.reject(new Error('offlineLockUnavailable'));
    return locks.request(`${name}:sync`, run);
  }
  async function reviseTaskLocation(scope, id, { placeId, assetId }) {
    const key = crypto.randomUUID();
    const updated = await withSyncLock(() => transaction(['pending_ops', 'mirror'], 'readwrite', (tx, done) => {
      const active = tx.objectStore('mirror').get('active');
      active.onsuccess = () => {
        if (!scope || active.result?.value?.scope !== scope) return;
        const queue = tx.objectStore('pending_ops'), request = queue.get(id);
        request.onsuccess = () => {
          const op = request.result;
          if (op?.scope !== scope || !taskLocationNeedsReview(op)) return;
          const { placeId: _place, assetId: _asset, ...payload } = op.payload;
          if (placeId) payload.placeId = placeId;
          if (assetId) payload.assetId = assetId;
          queue.put({ ...op, payload, status: 'pending', idempotency_key: key, error: null });
          done(true);
        };
      };
    }));
    if (!updated) throw new Error('taskLocationDraftChanged');
  }
  async function reviseAttachmentProvenance(scope, id, { source, reason }) {
    const valid = (value, limit) => typeof value === 'string' && value.trim().length > 0 &&
      value.trim().length <= limit && value.isWellFormed() && !value.includes('\0');
    if (!valid(source, 80) || !valid(reason, 1000)) throw new Error('attachmentProvenanceRequired');
    const provenance = { source: source.trim(), reason: reason.trim() };
    const updated = await withSyncLock(() => transaction(['pending_ops', 'mirror'], 'readwrite', (tx, done) => {
      const active = tx.objectStore('mirror').get('active');
      active.onsuccess = () => {
        if (!scope || active.result?.value?.scope !== scope) return;
        const queue = tx.objectStore('pending_ops'), request = queue.get(id);
        request.onsuccess = () => {
          const op = request.result;
          if (op?.scope !== scope || !attachmentProvenanceNeedsReview(op)) return;
          const { before_ids, ...queued } = op;
          queue.put({ ...queued, ...(mayHaveUploaded(op) ? { before_ids } : {}), payload: { ...op.payload, provenance },
            status: 'pending', idempotency_key: crypto.randomUUID(), error: null });
          done(true);
        };
      };
    }));
    if (!updated) throw new Error('attachmentProvenanceDraftChanged');
  }
  async function enqueue(input, { requireActive = false } = {}) {
    if (!types.includes(input.op_type) || !input.scope) throw new Error('invalidData');
    if (attachmentProvenanceNeedsReview(input)) throw new Error('attachmentProvenanceRequired');
    const id = input.id || crypto.randomUUID();
    const op = { ...input, id, entity_id: input.entity_id || id, idempotency_key: input.idempotency_key || id,
      created_at: input.created_at || new Date().toISOString(), retries: 0, status: 'pending' };
    const save = () => transaction(['pending_ops', 'mirror', 'mappings'], 'readwrite', (tx, done) => {
      const queue = tx.objectStore('pending_ops');
      const mirror = tx.objectStore('mirror');
      const add = () => {
        const all = queue.getAll();
        all.onsuccess = () => {
          const duplicate = all.result.find(item => item.scope === op.scope && (item.id === id || item.idempotency_key === op.idempotency_key));
          if (duplicate) return done(duplicate);
          const receipt = tx.objectStore('mappings').get(`${op.scope}:${op.entity_id}`);
          receipt.onsuccess = () => {
            if (receipt.result && op.op_type.startsWith('create_')) return done({ ...op, status: 'confirmed', result: receipt.result.value });
            // LWW for a diary slot that has never been submitted; preserve its client identity and FIFO position.
            const older = op.op_type === 'create_diary' && all.result.find(item => item.scope === op.scope && item.op_type === op.op_type && item.status === 'pending' && item.retries === 0 &&
              ['siteId', 'date', 'shift'].every(key => item.payload[key] === op.payload[key]));
            if (older) {
              const winner = Date.parse(op.created_at) > Date.parse(older.created_at) ? { ...older, payload: op.payload, created_at: op.created_at } : older;
              queue.put(winner); return done(winner);
            }
            const counter = mirror.get('sequence');
            counter.onsuccess = () => {
              op.sequence = (counter.result?.value || 0) + 1;
              mirror.put({ id: 'sequence', value: op.sequence });
              queue.add(op); done(op);
            };
          };
      };
      };
      if (!requireActive) add();
      else {
        const active = mirror.get('active');
        active.onsuccess = () => { if (active.result?.value?.scope === op.scope) add(); };
      }
    });
    const result = await (locks ? withSyncLock(save) : save());
    if (!result) throw new Error('authRequired');
    return result;
  }
  async function confirm(op, result) {
    await transaction(['pending_ops', 'mirror', 'mappings'], 'readwrite', tx => {
      if (op.op_type.startsWith('create_')) {
        tx.objectStore('mappings').put({ id: `${op.scope}:${op.entity_id}`, value: result });
        const queue = tx.objectStore('pending_ops');
        const remaining = queue.getAll();
        remaining.onsuccess = () => {
          for (const dependent of remaining.result) {
            if (dependent.scope !== op.scope || dependent.id === op.id) continue;
            if (dependent.op_type === 'transition_task' && dependent.payload.task.id === op.entity_id) {
              dependent.payload.task.id = result.id; dependent.entity_id = result.id; queue.put(dependent);
            }
            if (dependent.op_type === 'create_attachment' && dependent.payload.entity_id === op.entity_id) {
              dependent.payload.entity_id = result.id; queue.put(dependent);
            }
          }
        };
      }
      const mirror = tx.objectStore('mirror');
      const request = mirror.get(`state:${op.scope}`);
      request.onsuccess = () => {
        if (request.result) {
          const value = request.result.value, key = collection(op.op_type);
          value[key] = [...(value[key] || []).filter(item => ![op.entity_id, result.id].includes(item.id)), result];
          mirror.put({ id: `state:${op.scope}`, value });
        }
        tx.objectStore('pending_ops').delete(op.id);
      };
    });
  }
  async function confirmedCreation(scope, id) { return (await read('mappings', `${scope}:${id}`))?.value; }
  async function resolveId(scope, id) { return (await confirmedCreation(scope, id))?.id || id; }
  function holdAttachmentForProvenance(op) {
    const { before_ids, ...queued } = op;
    return put('pending_ops', { ...queued, ...(mayHaveUploaded(op) ? { before_ids } : {}), status: 'needs_provenance', error: null });
  }
  async function reconcile(api, op, payload) {
    if (op.op_type === 'create_diary') {
      return (await api.listDiary({ siteId: payload.siteId })).find(entry =>
        ['date', 'shift', 'plan', 'actual', 'blockers', 'next'].every(key => (entry[key] || '') === (payload[key] || '')));
    }
    if (op.op_type === 'create_attachment') {
      const digest = await crypto.subtle.digest('SHA-256', await payload.blob.arrayBuffer());
      const hash = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
      return (await api.listAttachments({ site_id: payload.site_id, entity_type: payload.entity_type, entity_id: payload.entity_id }))
        .find(entry => !op.before_ids?.includes(entry.id) && (!isEvidenceUpload(op) || !entry.provenance) &&
          entry.filename === payload.filename && entry.content_sha256 === hash && entry.size === payload.blob.size);
    }
    if (op.op_type === 'transition_task') {
      const task = await api.getTask(payload.task.id);
      const event = task.events?.find(event => !op.before_ids?.includes(event.id) && event.from_status === payload.task.status && event.to_status === payload.input.to &&
        event.actor === payload.input.actor && (payload.input.waiver !== true || event.waiver === true) && (event.note || '') === (payload.input.note || '') && (event.reason || '') === (payload.input.reason || ''));
      return event ? task : undefined;
    }
  }
  async function replayOps(api, { scope, userId, currentDiaryId } = {}) {
    return withSyncLock(async () => {
      const summary = { confirmed: 0, failed: 0, pending: 0 };
      const active = await getMirror('active');
      if (!scope || active?.scope !== scope || active.baseUrl !== api.baseUrl) return summary;
      const session = await api.me(); // Never replay using a cached identity or another user's cookie.
      if (session.user.id !== userId) throw new Error('offlineSessionChanged');
      if (session.password_change_required) return summary;
      for (const queued of await listOps(scope)) {
        // Earlier acknowledgements may have resolved this operation's client IDs.
        let op = await read('pending_ops', queued.id);
        if (!op) continue;
        if ((await getMirror('active'))?.scope !== scope) break;
        const needsProvenance = attachmentProvenanceNeedsReview(op);
        // A pre-update upload may already have reached the server before its response was lost.
        const reconcileLegacyUpload = isEvidenceUpload(op) && Array.isArray(op.before_ids) &&
          (!needsProvenance || ['sending', 'uncertain'].includes(op.status));
        if (needsProvenance && !reconcileLegacyUpload) {
          if (op.status !== 'needs_provenance') await holdAttachmentForProvenance(op);
          continue;
        }
        if (!canReplayOp(op)) continue;
        const payload = structuredClone(op.payload);
        const idempotent = op.op_type === 'create_task' || (op.op_type === 'create_attachment' && Boolean(payload.provenance));
        const dependency = op.op_type === 'transition_task' ? payload.task.id : op.op_type === 'create_attachment' ? payload.entity_id : null;
        try {
          if (dependency) {
            const blockers = (await listOps(scope)).filter(item => item.sequence < op.sequence && item.entity_id === dependency);
            if (blockers.length) throw failed('SYNC_DEPENDENCY_FAILED');
            const resolved = await resolveId(scope, dependency);
            if (op.op_type === 'transition_task') payload.task.id = resolved;
            else payload.entity_id = resolved;
          }
          if (reconcileLegacyUpload || (['sending', 'uncertain'].includes(op.status) && !idempotent)) {
            const result = await reconcile(api, op, payload);
            if (result) { await confirm(op, result); summary.confirmed++; continue; }
            if (needsProvenance) { await holdAttachmentForProvenance(op); continue; }
            if (!reconcileLegacyUpload) throw failed('SYNC_UNCERTAIN');
            delete op.before_ids;
          }
          // Record the pre-request state before a non-idempotent write to reconcile a lost response.
          if (op.op_type === 'transition_task') op.before_ids = (await api.getTask(payload.task.id)).events?.map(event => event.id) || [];
          if (op.op_type === 'create_attachment' && !idempotent) op.before_ids = (await api.listAttachments({ site_id: payload.site_id, entity_type: payload.entity_type, entity_id: payload.entity_id })).map(entry => entry.id);
          op = { ...op, status: 'sending', retries: op.retries + 1 };
          await put('pending_ops', op);
          const options = { idempotencyKey: op.idempotency_key };
          let result;
          if (op.op_type === 'create_task') result = await api.createTask(payload, options);
          if (op.op_type === 'transition_task') result = await api.transitionTask(payload.task, payload.input, options);
          if (op.op_type === 'create_diary') {
            // A delayed replay keeps the date and shift captured when the entry was drafted.
            if (op.id !== currentDiaryId) delete payload.useServerDay;
            result = await api.createDiary(payload, options);
          }
          if (op.op_type === 'create_attachment') result = await api.createAttachment(payload, options);
          await confirm(op, result); summary.confirmed++;
        } catch (error) {
          // A pending privacy notice re-acknowledgement or separate consent is a
          // server gate, not a failed operation: keep the queue pending and replay
          // it after the person resolves the gate in the application.
          const noticeGate = error.status === 409
            && ['PRIVACY_NOTICE_REACK_REQUIRED', 'PRIVACY_CONSENT_REQUIRED'].includes(error.code);
          const transient = noticeGate || !error.status || error.status >= 500 || [401, 408, 429].includes(error.status);
          if (needsProvenance) {
            if (transient) break;
            await holdAttachmentForProvenance(op);
            continue;
          }
          // A notice gate rejects before any domain mutation, so the write was
          // not applied and stays pending instead of becoming uncertain.
          const uncertain = transient && !noticeGate && op.status === 'sending' && !idempotent && ![401, 429].includes(error.status);
          op = { ...op, status: transient ? (uncertain ? 'uncertain' : 'pending') : 'failed', error: { code: error.code || error.message, status: error.status || 0 } };
          await put('pending_ops', op);
          if (transient) break; // Keep FIFO order when the server cannot confirm the head.
          summary.failed++;
        }
      }
      summary.pending = (await listOps(scope)).filter(canReplayOp).length;
      return summary;
    });
  }
  return { openDb, enqueue, listOps, removeOp, replayOps, getMirror, setMirror, purgeScope, quarantineScope, discardQuarantine, clearQuarantine, getQuarantineStatus, listQuarantineStatuses, runQuarantineMaintenance, withSyncLock, confirmedCreation, reviseTaskLocation, reviseAttachmentProvenance };
}

// Overlay only queued local creations. A proposed transition never replaces the authoritative status.
export function overlayPending(state, ops) {
  const result = structuredClone(state);
  for (const key of ['tasks', 'diary', 'attachments']) result[key] = (result[key] || []).filter(item => !item.localOnly).map(({ syncStatus, ...item }) => item);
  for (const op of ops) {
    const key = collection(op.op_type);
    if (!key) continue;
    let entity = result[key].find(item => item.id === op.entity_id);
    if (!entity && op.op_type !== 'transition_task') {
      entity = { ...op.payload, id: op.entity_id, localOnly: true, createdAt: op.created_at, created_at: op.created_at };
      if (op.op_type === 'create_task') Object.assign(entity, { status: 'todo', events: [] });
      result[key].push(entity);
    }
    if (entity) entity.syncStatus = entity.syncStatus === 'failed' ? 'failed' : op.status === 'failed' ? 'failed' : 'pending';
  }
  return result;
}

const defaultStore = createOfflineStore();
export const { openDb, enqueue, listOps, removeOp, replayOps, getMirror, setMirror, purgeScope, quarantineScope, discardQuarantine, clearQuarantine, getQuarantineStatus, listQuarantineStatuses, runQuarantineMaintenance, withSyncLock, confirmedCreation, reviseTaskLocation, reviseAttachmentProvenance } = defaultStore;
export async function registerSync(registration) {
  try { await registration?.sync?.register(SYNC_TAG); } catch { /* The page's online/visibility/retry hooks remain available. */ }
}
