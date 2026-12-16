import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createUser } from '../server/create-user.mjs';
import { createSite } from '../server/repository.mjs';
import { applyErasure, parseErasureArgs, planErasure, retryObjectDeletions } from '../scripts/erasure-request.mjs';
import { openTestDb, isPg } from './helpers/db.mjs';

const password = 'Synthetic-password-123';
const email = 'erasure-target@example.invalid';

async function withUser(t) {
  const opened = await openTestDb();
  t.after(opened.close);
  const user = await createUser(opened.db, { email, name: 'Synthetic target', password });
  return { db: opened.db, user };
}

async function addSession(db, userId) {
  const now = new Date();
  await db.run(`INSERT INTO sessions (id, user_id, token_hash, created_at, expires_at)
    VALUES (?, ?, ?, ?, ?)`, randomUUID(), userId, `hash-${randomUUID()}`, now.toISOString(),
  new Date(now.getTime() + 86_400_000).toISOString());
}

const count = async (db, sql) => Number((await db.get(sql)).n);

async function addWork(db, userId) {
  const site = await createSite(db, { code: 'TEST-ERASURE', name: 'Synthetic erasure site' });
  await db.run(`INSERT INTO planning_import_runs (id, site_id, family, created_by, created_at)
    VALUES (?, ?, 'synthetic', ?, ?)`, randomUUID(), site.id, userId, new Date().toISOString());
  return site;
}

async function addAttachment(db, siteId, userId, { entityType = 'task', entityId = randomUUID() } = {}) {
  const id = randomUUID();
  await db.run(`INSERT INTO attachments (id, site_id, entity_type, entity_id, filename, mime, size,
    content_sha256, storage_locator, manifest_version, uploaded_by, created_at)
    VALUES (?, ?, ?, ?, 'synthetic.txt', 'text/plain', 1, ?, ?, 'v1', ?, ?)`,
  id, siteId, entityType, entityId, 'a'.repeat(64), `synthetic/${id}.txt`, userId, new Date().toISOString());
  return id;
}

async function addAuthEvent(db, userId) {
  await db.run(`INSERT INTO auth_events (id, user_id, event, outcome, detail_json, created_at)
    VALUES (?, ?, 'login.success', 'success', '{}', ?)`, randomUUID(), userId, new Date().toISOString());
}

test('dry run reports the plan without writing', async t => {
  const { db, user } = await withUser(t);
  await addSession(db, user.id);
  const plan = await planErasure(db, email);
  t.assert.strictEqual(plan.dryRun, true);
  t.assert.strictEqual(plan.applied, false);
  t.assert.strictEqual(plan.userId, user.id);
  t.assert.deepStrictEqual(plan.account, [{ table: 'users', rows: 1 }, { table: 'sessions', rows: 1 }]);
  t.assert.ok(plan.retained.authEventsWindowDays > 0);
  t.assert.match(plan.retained.note, /append-only/);
  t.assert.match(plan.retained.note, /anonymis/);
  t.assert.ok(!JSON.stringify(plan).includes(email));
  t.assert.strictEqual(await count(db, 'SELECT COUNT(*) AS n FROM users'), 1);
  t.assert.strictEqual(await count(db, 'SELECT COUNT(*) AS n FROM sessions'), 1);
  t.assert.strictEqual(await count(db, 'SELECT COUNT(*) AS n FROM auth_events'), 0);
});

test('apply removes an account without work and leaves an anonymised erasure audit event', async t => {
  const { db, user } = await withUser(t);
  await addSession(db, user.id);
  const result = await applyErasure(db, email);
  t.assert.strictEqual(result.applied, true);
  t.assert.strictEqual(result.deleted.users, 1);
  t.assert.strictEqual(await count(db, 'SELECT COUNT(*) AS n FROM users'), 0);
  t.assert.strictEqual(await count(db, 'SELECT COUNT(*) AS n FROM sessions'), 0);
  const events = await db.all("SELECT user_id, event, outcome, detail_json FROM auth_events WHERE event = 'account.erased'");
  t.assert.strictEqual(events.length, 1);
  // The account is gone, so the FK anonymises the event together with the rest.
  t.assert.strictEqual(events[0].user_id, null);
  t.assert.strictEqual(events[0].outcome, 'success');
  const detail = JSON.parse(events[0].detail_json);
  t.assert.strictEqual(detail.source, 'cli');
  t.assert.strictEqual(detail.forced, false);
  t.assert.strictEqual(detail.deleted.users, 1);
  t.assert.strictEqual(detail.deleted.sessions, 1);
  t.assert.deepStrictEqual(detail.anonymized, {});
  t.assert.strictEqual(detail.blockers, 0);
  t.assert.ok(!events[0].detail_json.includes(email));
});

test('apply refuses work rows without the explicit force option', async t => {
  const { db, user } = await withUser(t);
  await addWork(db, user.id);
  const plan = await planErasure(db, email);
  t.assert.strictEqual(plan.requiresForceWithWork, true);
  t.assert.deepStrictEqual(plan.work, [{ table: 'planning_import_runs', deleted: 1, anonymized: 0 }]);
  await assert.rejects(() => applyErasure(db, email), error => {
    t.assert.strictEqual(error.code, 'ERASURE_WORK_REQUIRES_FORCE');
    t.assert.ok(!error.message.includes(email));
    return true;
  });
  t.assert.strictEqual(await count(db, 'SELECT COUNT(*) AS n FROM users'), 1);
  t.assert.strictEqual(await count(db, 'SELECT COUNT(*) AS n FROM planning_import_runs'), 1);
  t.assert.strictEqual(await count(db, 'SELECT COUNT(*) AS n FROM auth_events'), 0);
});

test('an integrity blocker is named with its constraint and row count', async t => {
  const { db, user } = await withUser(t);
  const other = await createUser(db, { email: 'erasure-other@example.invalid', name: 'Other', password });
  const site = await addWork(db, user.id);
  const now = new Date().toISOString();
  await db.run(`INSERT INTO places (id, site_id, kind, name, created_at, updated_at, created_by)
    VALUES (?, ?, 'zone', 'Synthetic place', ?, ?, ?)`, randomUUID(), site.id, now, now, user.id);
  const place = await db.get('SELECT id FROM places');
  await db.run(`INSERT INTO assets (id, site_id, tag, name, category, status, created_at, updated_at, revision)
    VALUES (?, ?, 'T-1', 'Synthetic asset', 'tool', 'planned', ?, ?, 1)`, randomUUID(), site.id, now, now);
  const asset = await db.get('SELECT id FROM assets');
  await db.run(`INSERT INTO asset_positions (asset_id, place_id, site_id, valid_from, created_by, recorded_path)
    VALUES (?, ?, ?, ?, ?, 'root')`, asset.id, place.id, site.id, now, other.id);
  const plan = await planErasure(db, email);
  t.assert.strictEqual(plan.blockers.length, 1);
  t.assert.match(plan.blockers[0].constraint, /asset_positions/);
  t.assert.strictEqual(plan.blockers[0].rows, 1);
  await assert.rejects(() => applyErasure(db, email, { forceWithWork: true }), error => {
    t.assert.strictEqual(error.code, 'ERASURE_BLOCKED');
    return true;
  });
  t.assert.strictEqual(await count(db, 'SELECT COUNT(*) AS n FROM users'), 2);
});

test('an unknown subject is reported without echoing the supplied address', async t => {
  const { db } = await withUser(t);
  await assert.rejects(() => planErasure(db, 'missing-person@example.invalid'), error => {
    t.assert.strictEqual(error.code, 'ERASURE_USER_NOT_FOUND');
    t.assert.ok(!error.message.includes('missing-person'));
    return true;
  });
});

test('the command requires --apply and rejects force without it', () => {
  assert.deepStrictEqual(parseErasureArgs([email]), {
    target: email, retryObjects: null, json: false, apply: false, forceWithWork: false, dryRun: false, mode: 'erase',
  });
  assert.throws(() => parseErasureArgs([email, '--force-with-work']), { code: 'INVALID_COMMAND' });
  assert.throws(() => parseErasureArgs([email, '--apply', '--dry-run']), { code: 'INVALID_COMMAND' });
});

test('a cascading child is not reported as an integrity blocker', async t => {
  const { db, user } = await withUser(t);
  const site = await addWork(db, user.id);
  const messageId = randomUUID();
  const now = new Date().toISOString();
  await db.run(`INSERT INTO client_messages (id, site_id, subject, body, locale, created_by,
    created_at, updated_at, version)
    VALUES (?, ?, 'Synthetic subject', 'Synthetic body', 'en', ?, ?, ?, 0)`,
  messageId, site.id, user.id, now, now);
  await db.run(`INSERT INTO client_message_recipients (id, message_id, email, ordinal)
    VALUES (?, ?, 'recipient@example.invalid', 0)`, randomUUID(), messageId);
  const plan = await planErasure(db, email);
  t.assert.deepStrictEqual(plan.blockers, []);
  await applyErasure(db, email, { forceWithWork: true });
  t.assert.strictEqual(await count(db, 'SELECT COUNT(*) AS n FROM client_messages'), 0);
  t.assert.strictEqual(await count(db, 'SELECT COUNT(*) AS n FROM client_message_recipients'), 0);
});

test('an attachment frozen in a published handover revision blocks the erasure', async t => {
  const { db, user } = await withUser(t);
  const site = await addWork(db, user.id);
  const attachmentId = await addAttachment(db, site.id, user.id);
  const now = new Date().toISOString();
  const dossierId = randomUUID(), revisionId = randomUUID();
  await db.run(`INSERT INTO handover_dossiers (id, site_id, title, created_at, updated_at)
    VALUES (?, ?, 'Synthetic dossier', ?, ?)`, dossierId, site.id, now, now);
  await db.run(`INSERT INTO handover_dossier_revisions (id, dossier_id, revision, status, title,
    intended_use, created_at, updated_at) VALUES (?, ?, 1, 'published', 'Synthetic revision', 'test', ?, ?)`,
  revisionId, dossierId, now, now);
  await db.run(`INSERT INTO handover_revision_refs (id, revision_id, ref_kind, ref_id, label, ref_status,
    position, created_at) VALUES (?, ?, 'evidence', ?, 'Synthetic evidence', 'ok', 1, ?)`,
  randomUUID(), revisionId, attachmentId, now);
  const plan = await planErasure(db, email);
  t.assert.strictEqual(plan.blockers.some(row => row.constraint === 'handover_revision_refs.ref_id'), true);
  await assert.rejects(() => applyErasure(db, email, { forceWithWork: true }), { code: 'ERASURE_BLOCKED' });
  t.assert.strictEqual(await count(db, 'SELECT COUNT(*) AS n FROM users'), 1);
});

test('a place referenced by a handover revision blocks the erasure', async t => {
  const { db, user } = await withUser(t);
  const site = await addWork(db, user.id);
  const now = new Date().toISOString(), placeId = randomUUID(), dossierId = randomUUID(), revisionId = randomUUID();
  await db.run(`INSERT INTO places (id, site_id, kind, name, created_at, updated_at, created_by)
    VALUES (?, ?, 'zone', 'Synthetic place', ?, ?, ?)`, placeId, site.id, now, now, user.id);
  await db.run(`INSERT INTO handover_dossiers (id, site_id, title, created_at, updated_at)
    VALUES (?, ?, 'Synthetic dossier', ?, ?)`, dossierId, site.id, now, now);
  await db.run(`INSERT INTO handover_dossier_revisions (id, dossier_id, revision, status, title,
    intended_use, created_at, updated_at) VALUES (?, ?, 1, 'published', 'Synthetic revision', 'test', ?, ?)`,
  revisionId, dossierId, now, now);
  await db.run(`INSERT INTO handover_revision_refs (id, revision_id, ref_kind, ref_id, label, ref_status,
    position, created_at) VALUES (?, ?, 'place', ?, 'Synthetic place', 'ok', 1, ?)`,
  randomUUID(), revisionId, placeId, now);
  const plan = await planErasure(db, email);
  t.assert.strictEqual(plan.blockers.some(row => row.constraint === 'handover_revision_refs.place'), true);
  await assert.rejects(() => applyErasure(db, email, { forceWithWork: true }), { code: 'ERASURE_BLOCKED' });
  t.assert.strictEqual(await count(db, 'SELECT COUNT(*) AS n FROM users'), 1);
});

test('an attachment on an issued document revision blocks the erasure', async t => {
  const { db, user } = await withUser(t);
  const other = await createUser(db, { email: 'revision-author@example.invalid', name: 'Author', password });
  const site = await createSite(db, { code: 'TEST-DOCUMENT', name: 'Synthetic document site' });
  const now = new Date().toISOString(), documentId = randomUUID(), revisionId = randomUUID();
  await db.run(`INSERT INTO documents (id, site_id, number, display_number, title, category, issuer,
    created_at, created_by, updated_at) VALUES (?, ?, 'D-1', 'D-1', 'Synthetic document', 'other', 'Synthetic',
    ?, ?, ?)`, documentId, site.id, now, other.id, now);
  await db.run(`INSERT INTO document_revisions (id, document_id, site_id, seq, title, created_at, created_by)
    VALUES (?, ?, ?, 1, 'Synthetic revision', ?, ?)`, revisionId, documentId, site.id, now, other.id);
  await db.run(`INSERT INTO document_revision_events (id, revision_id, site_id, event, actor_id, at)
    VALUES (?, ?, ?, 'issued', ?, ?)`, randomUUID(), revisionId, site.id, other.id, now);
  await addAttachment(db, site.id, user.id, { entityType: 'document_revision', entityId: revisionId });
  const plan = await planErasure(db, email);
  t.assert.strictEqual(plan.blockers.some(row => row.constraint === 'document_revision_events.issued'), true);
  await assert.rejects(() => applyErasure(db, email, { forceWithWork: true }), { code: 'ERASURE_BLOCKED' });
  t.assert.strictEqual(await count(db, 'SELECT COUNT(*) AS n FROM users'), 2);
});

test('a document whose revision was issued by someone else blocks the erasure', async t => {
  const { db, user } = await withUser(t);
  const other = await createUser(db, { email: 'issuer@example.invalid', name: 'Issuer', password });
  const site = await createSite(db, { code: 'TEST-ISSUED', name: 'Synthetic issued site' });
  const now = new Date().toISOString(), documentId = randomUUID(), revisionId = randomUUID();
  await db.run(`INSERT INTO documents (id, site_id, number, display_number, title, category, issuer,
    created_at, created_by, updated_at) VALUES (?, ?, 'D-3', 'D-3', 'Synthetic document', 'other', 'Synthetic',
    ?, ?, ?)`, documentId, site.id, now, user.id, now);
  await db.run(`INSERT INTO document_revisions (id, document_id, site_id, seq, title, created_at, created_by)
    VALUES (?, ?, ?, 1, 'Synthetic revision', ?, ?)`, revisionId, documentId, site.id, now, other.id);
  await db.run(`INSERT INTO document_revision_events (id, revision_id, site_id, event, actor_id, at)
    VALUES (?, ?, ?, 'issued', ?, ?)`, randomUUID(), revisionId, site.id, other.id, now);
  const plan = await planErasure(db, email);
  t.assert.strictEqual(plan.blockers.some(row => row.constraint === 'document_revision_events.issued_document'), true);
  await assert.rejects(() => applyErasure(db, email, { forceWithWork: true }), { code: 'ERASURE_BLOCKED' });
  t.assert.strictEqual(await count(db, 'SELECT COUNT(*) AS n FROM documents'), 1);
});

test('an attachment on a closed NCR blocks the erasure', async t => {
  const { db, user } = await withUser(t);
  const other = await createUser(db, { email: 'ncr-author@example.invalid', name: 'Author', password });
  const site = await createSite(db, { code: 'TEST-NCR', name: 'Synthetic NCR site' });
  const now = new Date().toISOString(), ncrId = randomUUID();
  await db.run(`INSERT INTO quality_ncrs (id, site_id, number, display_number, title, description,
    severity, responsible_company_name, status, created_at, created_by, updated_at)
    VALUES (?, ?, 1, 'NCR-1', 'Synthetic NCR', 'Synthetic description', 'low', 'Synthetic company',
    'closed', ?, ?, ?)`, ncrId, site.id, now, other.id, now);
  await addAttachment(db, site.id, user.id, { entityType: 'quality_ncr', entityId: ncrId });
  const plan = await planErasure(db, email);
  t.assert.strictEqual(plan.blockers.some(row => row.constraint === 'quality_ncrs_evidence_frozen'), true);
  await assert.rejects(() => applyErasure(db, email, { forceWithWork: true }), { code: 'ERASURE_BLOCKED' });
  t.assert.strictEqual(await count(db, 'SELECT COUNT(*) AS n FROM users'), 2);
});

test('the only owner of a site blocks the erasure until ownership moves', async t => {
  const { db, user } = await withUser(t);
  const site = await createSite(db, { code: 'TEST-OWNER', name: 'Synthetic owned site' });
  await db.run(`INSERT INTO site_members (site_id, user_id, role) VALUES (?, ?, 'owner')`, site.id, user.id);
  const plan = await planErasure(db, email);
  t.assert.strictEqual(plan.blockers.some(row => row.constraint === 'site_members_owner_required'), true);
  await assert.rejects(() => applyErasure(db, email), { code: 'ERASURE_BLOCKED' });
  t.assert.strictEqual(await count(db, 'SELECT COUNT(*) AS n FROM users'), 1);
});

test('a document and its immutable revision report a named blocker instead of a cycle', async t => {
  const { db, user } = await withUser(t);
  const site = await createSite(db, { code: 'TEST-CYCLE', name: 'Synthetic cycle site' });
  const now = new Date().toISOString(), documentId = randomUUID(), revisionId = randomUUID();
  await db.run(`INSERT INTO documents (id, site_id, number, display_number, title, category, issuer,
    created_at, created_by, updated_at) VALUES (?, ?, 'D-2', 'D-2', 'Synthetic document', 'other', 'Synthetic',
    ?, ?, ?)`, documentId, site.id, now, user.id, now);
  await db.run(`INSERT INTO document_revisions (id, document_id, site_id, seq, title, created_at, created_by)
    VALUES (?, ?, ?, 1, 'Synthetic revision', ?, ?)`, revisionId, documentId, site.id, now, user.id);
  const plan = await planErasure(db, email);
  t.assert.strictEqual(plan.blockers.some(row => row.table === 'document_revisions'), true);
  await assert.rejects(() => applyErasure(db, email, { forceWithWork: true }), { code: 'ERASURE_BLOCKED' });
  t.assert.strictEqual(await count(db, 'SELECT COUNT(*) AS n FROM documents'), 1);
});

test('an invitation addressed to the subject is removed with the account', async t => {
  const { db, user } = await withUser(t);
  const inviter = await createUser(db, { email: 'inviter@example.invalid', name: 'Inviter', password });
  const now = new Date().toISOString();
  await db.run(`INSERT INTO invitations (id, email, token_hash, created_by, created_at, expires_at,
    locale, site_role) VALUES (?, ?, ?, ?, ?, ?, 'en', NULL)`,
  randomUUID(), email, `hash-${randomUUID()}`, inviter.id, now, new Date(Date.now() + 86_400_000).toISOString());
  const plan = await planErasure(db, email);
  t.assert.strictEqual(plan.invitationRecipients, 1);
  await applyErasure(db, email);
  t.assert.strictEqual(await count(db, 'SELECT COUNT(*) AS n FROM invitations'), 0);
  t.assert.strictEqual(await count(db, 'SELECT COUNT(*) AS n FROM users'), 1);
});

test('a signup request matched by the subject email is removed with the account', async t => {
  const { db } = await withUser(t);
  const now = new Date().toISOString();
  await db.run(`INSERT INTO signup_requests (id, email, decision_token_hash, status, requested_at)
    VALUES (?, ?, ?, 'approved', ?)`, randomUUID(), email, `hash-${randomUUID()}`, now);
  const plan = await planErasure(db, email);
  t.assert.strictEqual(plan.signupRequests, 1);
  await applyErasure(db, email);
  t.assert.strictEqual(await count(db, 'SELECT COUNT(*) AS n FROM signup_requests'), 0);
});

test('a failed object deletion leaves a durable retry record', async t => {
  const { db, user } = await withUser(t);
  const site = await addWork(db, user.id);
  await addAttachment(db, site.id, user.id);
  let fail = true;
  const storage = { delete: async () => { if (fail) throw new Error('synthetic storage failure'); } };
  const result = await applyErasure(db, email, { forceWithWork: true, storage });
  t.assert.deepStrictEqual(
    { selected: result.attachmentObjects.selected, deleted: result.attachmentObjects.deleted, pending: result.attachmentObjects.pending },
    { selected: 1, deleted: 0, pending: 1 });
  t.assert.strictEqual(result.attachmentObjects.recordWritten, true);
  t.assert.ok(result.objectEventId);
  const pending = await db.get(`SELECT user_id, event FROM auth_events WHERE id = ?`, result.objectEventId);
  t.assert.strictEqual(pending.event, 'account.erasure_objects_pending');
  // The pending object event is inserted before the account deletion, so the FK anonymises it too.
  t.assert.strictEqual(pending.user_id, null);
  const erased = await db.all("SELECT user_id FROM auth_events WHERE event = 'account.erased'");
  t.assert.strictEqual(erased.length, 1);
  t.assert.strictEqual(erased[0].user_id, null);
  const detail = JSON.parse((await db.get("SELECT detail_json FROM auth_events WHERE event = 'account.erased'")).detail_json);
  t.assert.strictEqual(detail.object_event_id, result.objectEventId);
  const deletionRecord = await db.get("SELECT user_id, outcome, detail_json FROM auth_events WHERE event = 'account.erasure_objects_deleted'");
  t.assert.strictEqual(deletionRecord.user_id, null);
  t.assert.strictEqual(deletionRecord.outcome, 'failure');
  t.assert.deepStrictEqual(JSON.parse(deletionRecord.detail_json), {
    pending_event_id: result.objectEventId, selected: 1, deleted: 0, pending: 1,
  });
  fail = false;
  const retry = await retryObjectDeletions(db, result.objectEventId, { storage });
  t.assert.deepStrictEqual({ selected: retry.selected, deleted: retry.deleted, pending: retry.pending },
    { selected: 1, deleted: 1, pending: 0 });
});

test('an account with an auth event plans clear and applies, anonymising the event', async t => {
  const { db, user } = await withUser(t);
  await addSession(db, user.id);
  await addAuthEvent(db, user.id);
  const plan = await planErasure(db, email);
  t.assert.deepStrictEqual(plan.blockers, []);
  t.assert.deepStrictEqual(plan.work, []);
  t.assert.deepStrictEqual(plan.account, [{ table: 'users', rows: 1 }, { table: 'sessions', rows: 1 }]);
  t.assert.strictEqual(plan.retained.authEvents, 1);
  const result = await applyErasure(db, email);
  t.assert.strictEqual(result.applied, true);
  t.assert.strictEqual(result.retained.authEvents, 1);
  t.assert.strictEqual(await count(db, 'SELECT COUNT(*) AS n FROM users'), 0);
  const events = await db.all("SELECT user_id, event FROM auth_events WHERE event = 'login.success'");
  t.assert.strictEqual(events.length, 1);
  // The row survives with a null user reference: rows kept, no identity.
  t.assert.strictEqual(events[0].user_id, null);
});

test('a failed post-commit deletion record is surfaced, not swallowed', async t => {
  const { db, user } = await withUser(t);
  const site = await addWork(db, user.id);
  await addAttachment(db, site.id, user.id);
  const storage = { delete: async () => {} };
  const failingDb = {
    transaction: fn => db.transaction(fn),
    get: (...args) => db.get(...args),
    all: (...args) => db.all(...args),
    run: async (sql, ...params) => {
      if (sql.includes('account.erasure_objects_deleted')) throw new Error('synthetic record failure');
      return await db.run(sql, ...params);
    },
  };
  const result = await applyErasure(failingDb, email, { forceWithWork: true, storage, dialect: isPg ? 'pg' : 'sqlite' });
  t.assert.deepStrictEqual(
    { selected: result.attachmentObjects.selected, deleted: result.attachmentObjects.deleted, pending: result.attachmentObjects.pending },
    { selected: 1, deleted: 1, pending: 0 });
  t.assert.strictEqual(result.attachmentObjects.recordWritten, false);
  t.assert.strictEqual(await count(db, "SELECT COUNT(*) AS n FROM auth_events WHERE event = 'account.erasure_objects_deleted'"), 0);
});
