import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createAsset } from '../server/assets.mjs';
import { createServer } from '../server/http.mjs';
import { saveModuleAccess } from '../server/module-access.mjs';
import { createPlace } from '../server/places.mjs';
import { createSite } from '../server/repository.mjs';
import { authFixture, requestListener } from './helpers/auth.mjs';

const installation = '2024-02-01T10:00:00.000Z';
const replacement = '2024-02-02T12:34:56.789Z';

async function checkHistory(t, { db, close }) {
  t.after(close);
  const site = await createSite(db, { code: randomUUID(), name: 'Example site' });
  const { users, cookies } = await authFixture(db, site);
  const { owner, editor, viewer, verifier } = users;
  const place = await createPlace(db, { siteId: site.id, name: 'Example room', kind: 'room' }, owner);
  const planned = (tag, siteId = site.id) => createAsset(db, {
    siteId, tag, name: 'Synthetic pump', category: 'pump', serialNumber: `SER-${tag}`,
  }, owner);
  const outgoing = await planned('SYN-OUT');
  const successor = await planned('SYN-IN');
  const request = requestListener(createServer(db));
  const api = (path, { role, ...options } = {}) => request(`/api/assets${path}`, { ...options, cookie: cookies[role] });
  const write = (id, action, body, role, key) => api(`/${id}/${action}`, {
    method: 'POST', role, body, headers: key ? { 'idempotency-key': key } : {},
  });
  const history = (id, role) => api(`/${id}/history`, { role });
  const installBody = { placeId: place.id, effectiveAt: installation, reason: 'Synthetic commissioning' };
  const replaceBody = { successorId: successor.id, effectiveAt: replacement, reason: 'Synthetic replacement' };
  const archiveBody = { reason: 'Synthetic archiving' };

  for (const role of ['viewer', 'verifier']) {
    for (const [action, body] of [['install', installBody], ['replace', replaceBody], ['archive', archiveBody]]) {
      const denied = await write(outgoing.id, action, body, role, randomUUID());
      assert.equal(denied.status, 403);
      assert.equal(denied.body.code, 'FORBIDDEN');
    }
  }

  const installKey = randomUUID();
  const replaceKey = randomUUID();
  const installed = await write(outgoing.id, 'install', installBody, 'editor', installKey);
  const replaced = await write(outgoing.id, 'replace', replaceBody, 'owner', replaceKey);
  const archived = await write(outgoing.id, 'archive', archiveBody, 'editor');
  assert.equal(installed.status, 200);
  assert.equal(replaced.status, 200);
  assert.equal(archived.status, 200);
  assert.equal(archived.body.status, 'replaced');
  assert.equal(archived.body.tag, outgoing.tag);
  assert.equal((await api(`/${successor.id}`, { role: 'viewer' })).body.tag, successor.tag);
  assert.deepEqual((await write(outgoing.id, 'install', installBody, 'editor', installKey)).body, installed.body);
  assert.deepEqual((await write(outgoing.id, 'replace', replaceBody, 'owner', replaceKey)).body, replaced.body);
  const archiveAgain = await write(outgoing.id, 'archive', archiveBody, 'editor');
  assert.equal(archiveAgain.status, 409);
  assert.equal(archiveAgain.body.code, 'ASSET_ARCHIVED');

  await saveModuleAccess(db, { siteId: site.id, memberId: editor.id, module: 'assets_write', allowed: false }, owner);
  const read = await history(outgoing.id, 'owner');
  assert.equal(read.status, 200);
  for (const role of ['viewer', 'verifier', 'editor']) {
    const result = await history(outgoing.id, role);
    assert.equal(result.status, 200);
    assert.deepEqual(result.body, read.body);
  }
  assert.equal(read.body.length, 4);
  assert.deepEqual(read.body.map(event => event.recordedAt), read.body.map(event => event.recordedAt).sort().reverse());
  const events = Object.fromEntries(read.body.map(event => [event.kind, event]));
  assert.deepEqual(Object.keys(events).sort(), ['archive', 'create', 'install', 'replace']);
  assert.deepEqual(events.install, {
    kind: 'install', actorName: editor.name, recordedAt: installed.body.updated_at, effectiveAt: installation,
    reason: installBody.reason, changes: { status: { from: 'planned', to: 'installed' },
      installed_on: { from: null, to: '2024-02-01' } },
  });
  assert.deepEqual(events.replace, {
    kind: 'replace', actorName: owner.name, recordedAt: replaced.body.updated_at, effectiveAt: replacement,
    reason: replaceBody.reason, changes: { status: { from: 'installed', to: 'replaced' } },
  });
  assert.deepEqual(events.archive, {
    kind: 'archive', actorName: editor.name, recordedAt: archived.body.archived_at, effectiveAt: archived.body.archived_at,
    reason: archiveBody.reason, changes: {},
  });
  assert.deepEqual(events.create.changes.serial_number, { from: null, to: outgoing.serial_number });
  const unchanged = await db.get("SELECT COUNT(*) AS total FROM audit_events WHERE entity_type = 'asset' AND entity_id = ?", outgoing.id);
  assert.equal(Number(unchanged.total), 4);

  const notFound = `/${randomUUID()}/history`;
  const italian = await api(notFound, { role: 'viewer', headers: { 'accept-language': 'it-IT' } });
  assert.equal(italian.status, 404);
  assert.equal(italian.body.code, 'ASSET_NOT_FOUND');
  assert.equal(italian.body.message, 'Asset non trovato o non accessibile.');
  await db.run("UPDATE users SET language = 'en' WHERE id = ?", verifier.id);
  const english = await api(notFound, { role: 'verifier', headers: { 'accept-language': 'it-IT' } });
  assert.equal(english.status, 404);
  assert.equal(english.body.code, italian.body.code);
  assert.equal(english.body.error, italian.body.error);
  assert.equal(english.body.message, 'Asset not found or inaccessible.');
  const conflict = await write(outgoing.id, 'replace', { ...replaceBody, reason: 'Synthetic conflicting edit' }, 'owner', replaceKey);
  assert.equal(conflict.status, 409);
  assert.equal(conflict.body.code, 'IDEMPOTENCY_KEY_REUSED');
  assert.match(conflict.body.message, /request key/);

  const sandbox = await createSite(db, { code: randomUUID(), name: 'Example sandbox' }, { demoSandbox: true });
  await db.run("INSERT INTO site_members VALUES (?, ?, 'owner')", sandbox.id, owner.id);
  const sandboxAsset = await planned('SYN-SANDBOX', sandbox.id);
  await db.run('UPDATE users SET demo_sandbox = TRUE WHERE id = ?', viewer.id);
  await db.run("UPDATE site_members SET role = 'demo_user' WHERE site_id = ? AND user_id = ?", site.id, viewer.id);
  await db.run("INSERT INTO site_members VALUES (?, ?, 'demo_user')", sandbox.id, viewer.id);
  assert.equal((await history(outgoing.id, 'viewer')).status, 404);
  // The demo membership on the production site is outside the demo scope (F-22):
  // the answer is the one for a site that does not exist.
  assert.equal((await write(successor.id, 'archive', archiveBody, 'viewer')).status, 404);
  assert.equal((await write(sandboxAsset.id, 'archive', archiveBody, 'viewer')).status, 200);
  const sandboxHistory = await history(sandboxAsset.id, 'viewer');
  assert.equal(sandboxHistory.status, 200);
  assert.equal(sandboxHistory.body.find(event => event.kind === 'archive').actorName, viewer.name);
  assert.equal((await history(outgoing.id)).status, 401);
  assert.equal((await api(`/${outgoing.id}/history`, { role: 'owner', method: 'DELETE' })).status, 404);
}

const pgSkip = !(process.env.DB_DRIVER === 'pg' && process.env.DATABASE_URL_TEST) &&
  'Requires DB_DRIVER=pg and DATABASE_URL_TEST for a dedicated test database.';

test('C-01e asset history on SQLite', { skip: process.env.DB_DRIVER === 'pg' && pgSkip }, async t => {
  const { openSqliteTestDb } = await import('./helpers/db.mjs');
  await checkHistory(t, await openSqliteTestDb());
});

test('C-01e asset history on PostgreSQL', { skip: pgSkip, timeout: 30000 }, async t => {
  const { openTestDb } = await import('./helpers/db.mjs');
  await checkHistory(t, await openTestDb());
});
