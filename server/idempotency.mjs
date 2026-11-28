import { RepositoryError, createTask } from './repository.mjs';
import { requireModule } from './module-access.mjs';
import { lockSite, requireUser } from './place-asset-scope.mjs';
import { setTaskLocation } from './task-locations.mjs';

function replay(row, route, requestHash) {
  if (row.route !== route || row.request_hash !== requestHash) {
    throw new RepositoryError(409, 'Idempotency key was already used for another request.', 'IDEMPOTENCY_KEY_REUSED');
  }
  return { status: row.status, body: JSON.parse(row.body) };
}

export async function replayIdempotentResponse(db, { route, key, requestHash, authorizeReplay }) {
  if (key === undefined) return undefined;
  const row = await db.get('SELECT * FROM idempotency_keys WHERE key = ?', key);
  if (!row) return undefined;
  await authorizeReplay?.();
  return replay(row, route, requestHash);
}

export async function idempotentResponse(db, { route, key, requestHash, status, authorizeReplay }, write) {
  if (key === undefined) {
    const run = async tx => ({ status, body: await write(tx) });
    return db.transaction ? db.transaction(run) : run(db);
  }
  const saved = async row => {
    await authorizeReplay?.();
    return replay(row, route, requestHash);
  };
  const previous = await replayIdempotentResponse(db, { route, key, requestHash, authorizeReplay });
  if (previous) return previous;
  try {
    return await db.transaction(async tx => {
      // The reservation and final response commit with the write.
      await tx.run(`INSERT INTO idempotency_keys (key, route, request_hash, status, body, created_at)
        VALUES (?, ?, ?, ?, ?, ?)`, key, route, requestHash, status, '', new Date().toISOString());
      const body = await write(tx);
      await tx.run('UPDATE idempotency_keys SET body = ? WHERE key = ?', JSON.stringify(body), key);
      return { status, body };
    });
  } catch (error) {
    // Read the winning reservation after the losing transaction rolls back.
    if (db.isUniqueViolation(error)) {
      const winner = await db.get('SELECT * FROM idempotency_keys WHERE key = ?', key);
      if (winner) return saved(winner);
    }
    throw error;
  }
}

export const hasTaskLocation = input => Object.hasOwn(input, 'placeId') || Object.hasOwn(input, 'assetId');

export function createTaskResponse(db, input, { key, requestHash, user } = {}) {
  const linked = hasTaskLocation(input);
  if (linked) requireUser(user);
  return idempotentResponse(db, { route: 'POST /api/tasks', key, requestHash, status: 201 }, async tx => {
    if (linked) {
      const site = input.siteId.trim();
      await lockSite(tx, site, user);
      await requireModule(tx, site, user, 'tasks');
    }
    const task = await createTask(tx, input);
    if (!linked) return task;
    const location = await setTaskLocation(tx, task, { placeId: input.placeId, assetId: input.assetId }, user);
    return { ...task, location };
  });
}
