// H3-3b: versioned privacy notice metadata and re-acknowledgement for
// existing users. The fixture data is synthetic throughout.
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { createContext, runInContext, runInNewContext } from 'node:vm';
import { PGlite } from '@electric-sql/pglite';
import { messages } from '../app/i18n.mjs';
import { ApiError } from '../app/api.mjs';
import { createOfflineStore, scopeFor } from '../app/offline.mjs';
import { createServer } from '../server/http.mjs';
import { migrate } from '../server/migrations/index.mjs';
import { translatePlaceholders } from '../server/storage/pg.mjs';
import { withSavepoint } from '../server/storage/savepoint.mjs';
import { createSite, createTask } from '../server/repository.mjs';
import { tokenHash } from '../server/auth.mjs';
import { changePermission, INVITATION_PERMISSION } from '../server/admin.mjs';
import { activationPage, activateInvitation, readInvitation } from '../server/invitations.mjs';
import {
  NOTICE_CHANGE_CLASSES,
  acknowledgePrivacyNotice,
  backfillPrivacyNoticeAcknowledgements,
  declaredNoticeChangeClass,
  ensureNoticeVersion,
  insertNoticeAcknowledgement,
  noticeChangeClass,
  noticeChangeSummary,
  noticeStatusForUser,
  privacyReackGate,
} from '../server/privacy-notices.mjs';
import { openSqliteTestDb, openTestDb } from './helpers/db.mjs';
import { authFixture, requestListener } from './helpers/auth.mjs';
import { approvedPrivacyConfig, NOTICE_URL, useNoticeUrl } from './helpers/privacy.mjs';
import { mockIndexedDB, mockLocks } from './helpers/indexeddb.mjs';

const PUBLIC_URL = 'https://invite.example.invalid';
const PASSWORD = 'Synthetic-test-password!';

function makeConfig({
  changeClass = 'substantial', summary, state = 'approved', version = '2.0-synthetic', incomplete = false,
} = {}) {
  const base = approvedPrivacyConfig();
  const notice = { ...base.notice, version, state };
  if (changeClass === 'absent') delete notice.changeClass;
  else if (changeClass !== null) notice.changeClass = changeClass;
  if (summary !== undefined) notice.changeSummary = summary;
  if (!incomplete) return { ...base, notice };
  return { ...base, notice, operator: { ...base.operator, name: '' } };
}

async function pgliteDatabase() {
  const pg = new PGlite();
  const parsers = { 1184: value => new Date(value).toISOString() };
  const adapt = connection => ({
    kind: 'pg',
    exec: sql => connection.exec(sql),
    all: async (sql, ...values) =>
      (await connection.query(translatePlaceholders(sql), values, { parsers })).rows,
    get: async (sql, ...values) =>
      (await connection.query(translatePlaceholders(sql), values, { parsers })).rows[0],
    run: async (sql, ...values) => ({
      rowCount: (await connection.query(translatePlaceholders(sql), values, { parsers })).affectedRows,
    }),
    isUniqueViolation: error => error.code === '23505',
  });
  const db = {
    ...adapt(pg),
    transaction: fn => pg.transaction(tx => fn({
      ...adapt(tx),
      savepoint: (name, run) => withSavepoint(sql => tx.exec(sql), name, run),
    })),
  };
  await migrate(db, { driver: 'pg', demoSandbox: false });
  return { db, close: () => pg.close() };
}

async function httpFixture(t, config = makeConfig(), { inviteOpen = true } = {}) {
  useNoticeUrl(t, NOTICE_URL);
  if (inviteOpen) {
    const previous = process.env.INVITATIONS_OPEN;
    process.env.INVITATIONS_OPEN = '1';
    t.after(() => {
      if (previous === undefined) delete process.env.INVITATIONS_OPEN;
      else process.env.INVITATIONS_OPEN = previous;
    });
  }
  const opened = await openTestDb();
  t.after(opened.close);
  const { db } = opened;
  const site = await createSite(db, { code: 'SYN-A', name: 'Synthetic private site alpha' });
  const { users, cookies } = await authFixture(db, site);
  const task = await createTask(db, {
    siteId: site.id, title: 'Synthetic private task alpha',
    executor: 'Example editor', verifier: 'Example verifier',
    executor_id: users.editor.id, verifier_id: users.verifier.id,
  });
  const mail = [];
  const mailer = async message => { mail.push(message); return { messageId: 'synthetic-mail' }; };
  mailer.assertConfigured = () => {};
  const request = requestListener(createServer(db, {
    privacyConfig: config, publicUrl: PUBLIC_URL, mailer,
    staticDir: new URL('../app/', import.meta.url).pathname,
  }));
  return { db, site, users, cookies, task, mail, request };
}

const ackRows = db => db.all('SELECT * FROM privacy_notice_acknowledgements ORDER BY acknowledged_at, id');
const versionRows = db => db.all('SELECT * FROM privacy_notice_versions ORDER BY recorded_at, version');
const ackEvents = db => db.all("SELECT * FROM auth_events WHERE event = 'privacy_notice_acknowledged' ORDER BY created_at, id");

// ---------------------------------------------------------------------------
// Migration replay and append-only triggers on both dialects.
for (const driver of ['sqlite', 'pglite']) {
  test(`migration 117 replays and enforces notice history on ${driver === 'sqlite' ? 'SQLite' : 'PGlite'}`, async t => {
    const database = driver === 'sqlite' ? await openSqliteTestDb() : await pgliteDatabase();
    t.after(database.close);
    const { db } = database;
    const dialect = driver === 'sqlite' ? 'sqlite' : 'pg';
    const bool = value => (driver === 'sqlite' ? (value ? 1 : 0) : value);
    const at = '2026-12-01T10:00:00.000Z';
    const applied = await db.all("SELECT version FROM schema_migrations WHERE version = '117'");
    assert.equal(applied.length, 1);
    assert.deepEqual(await versionRows(db), []);
    assert.deepEqual(await ackRows(db), []);
    assert.equal(await migrate(db, { driver: dialect, demoSandbox: false }), 0);

    const userId = randomUUID();
    await db.run(`INSERT INTO users (id, email, name, password_hash, password_algo, created_at)
      VALUES (?, ?, ?, 'synthetic', 'scrypt', ?)`,
    userId, `notice-${userId}@example.invalid`, 'Synthetic user', at);

    await db.run(`INSERT INTO privacy_notice_versions
      (version, change_class, summary, requires_reack, recorded_by, recorded_at, content_hash)
      VALUES (?, ?, ?, ?, ?, ?, ?)`,
    '1.0-synthetic', 'editorial', 'Synthetic summary', bool(false), 'privacy-config', at, null);
    await db.run(`INSERT INTO privacy_notice_versions
      (version, change_class, summary, requires_reack, recorded_by, recorded_at, content_hash)
      VALUES (?, ?, ?, ?, ?, ?, ?)`,
    '2.0-synthetic', 'substantial', 'Synthetic change', bool(true), 'privacy-config', at, 'a'.repeat(64));

    // Invalid class, inconsistent requires_reack, bad hash length and blank identity fail closed.
    await assert.rejects(() => db.run(`INSERT INTO privacy_notice_versions
      (version, change_class, summary, requires_reack, recorded_by, recorded_at, content_hash)
      VALUES ('bad-class', 'mystery', '', ?, 'privacy-config', ?, NULL)`, bool(true), at), /check|constraint/i);
    await assert.rejects(() => db.run(`INSERT INTO privacy_notice_versions
      (version, change_class, summary, requires_reack, recorded_by, recorded_at, content_hash)
      VALUES ('inconsistent', 'substantial', '', ?, 'privacy-config', ?, NULL)`, bool(false), at), /check|constraint/i);
    await assert.rejects(() => db.run(`INSERT INTO privacy_notice_versions
      (version, change_class, summary, requires_reack, recorded_by, recorded_at, content_hash)
      VALUES ('bad-hash', 'editorial', '', ?, 'privacy-config', ?, ?)`, bool(false), at, 'a'.repeat(63)), /check|constraint/i);
    await assert.rejects(() => db.run(`INSERT INTO privacy_notice_versions
      (version, change_class, summary, requires_reack, recorded_by, recorded_at, content_hash)
      VALUES ('   ', 'editorial', '', ?, 'privacy-config', ?, NULL)`, bool(false), at), /check|constraint/i);

    const ackId = randomUUID();
    await db.run(`INSERT INTO privacy_notice_acknowledgements
      (id, user_id, notice_version, method, acknowledged_at) VALUES (?, ?, ?, ?, ?)`,
    ackId, userId, '2.0-synthetic', 'reack', at);
    await assert.rejects(() => db.run(`INSERT INTO privacy_notice_acknowledgements
      (id, user_id, notice_version, method, acknowledged_at) VALUES (?, ?, ?, ?, ?)`,
    randomUUID(), userId, '2.0-synthetic', 'activation', at), /unique|duplicate/i);
    await assert.rejects(() => db.run(`INSERT INTO privacy_notice_acknowledgements
      (id, user_id, notice_version, method, acknowledged_at) VALUES (?, ?, ?, ?, ?)`,
    randomUUID(), userId, '3.0-synthetic', 'guessed', at), /check|constraint/i);
    await assert.rejects(() => db.run(`INSERT INTO privacy_notice_acknowledgements
      (id, user_id, notice_version, method, acknowledged_at) VALUES (?, ?, ?, ?, ?)`,
    randomUUID(), randomUUID(), '2.0-synthetic', 'activation', at), /foreign|constraint/i);

    // History is append-only on both tables.
    await assert.rejects(() => db.run("UPDATE privacy_notice_versions SET summary = 'rewritten' WHERE version = '1.0-synthetic'"), /append-only/i);
    await assert.rejects(() => db.run("DELETE FROM privacy_notice_versions WHERE version = '1.0-synthetic'"), /append-only/i);
    await assert.rejects(() => db.run("UPDATE privacy_notice_acknowledgements SET method = 'invitation' WHERE id = ?", ackId), /append-only/i);
    await assert.rejects(() => db.run('DELETE FROM privacy_notice_acknowledgements WHERE id = ?', ackId), /append-only/i);
    if (driver === 'pglite') {
      await assert.rejects(() => db.exec('TRUNCATE privacy_notice_versions'), /append-only/i);
      await assert.rejects(() => db.exec('TRUNCATE privacy_notice_acknowledgements'), /append-only/i);
    }
    assert.equal((await versionRows(db)).length, 2);
    assert.equal((await ackRows(db)).length, 1);
  });
}

// ---------------------------------------------------------------------------
// Classification, status, gate and backfill helpers.
test('classification helpers accept the closed enum and fail closed on missing or unknown classes', () => {
  assert.deepEqual(NOTICE_CHANGE_CLASSES, ['editorial', 'non_substantial', 'substantial', 'new_consent']);
  for (const value of NOTICE_CHANGE_CLASSES) {
    assert.equal(declaredNoticeChangeClass({ notice: { changeClass: ` ${value} ` } }), value);
    assert.equal(noticeChangeClass({ notice: { changeClass: value } }), value);
  }
  for (const value of [undefined, null, '', 'minor', 'substantial-ish', 3]) {
    const config = { notice: { changeClass: value } };
    assert.equal(declaredNoticeChangeClass(config), null);
    assert.equal(noticeChangeClass(config), 'substantial');
  }
  assert.equal(noticeChangeClass({}), 'substantial');

  assert.equal(noticeChangeSummary({ notice: { changeSummary: '  Synthetic change  ' } }), 'Synthetic change');
  assert.equal(noticeChangeSummary({ notice: { changeSummary: 'x'.repeat(1000) } }).length, 1000);
  assert.equal(noticeChangeSummary({ notice: { changeSummary: 'x'.repeat(1001) } }), '');
  assert.equal(noticeChangeSummary({ notice: { changeSummary: { it: 'Testo', en: 'Text' } } }, 'it'), 'Testo');
  assert.equal(noticeChangeSummary({ notice: { changeSummary: { it: 'Testo', en: 'Text' } } }, 'en'), 'Text');
  assert.equal(noticeChangeSummary({ notice: { changeSummary: { it: 'Solo italiano' } } }, 'it'), '');
  assert.equal(noticeChangeSummary({ notice: { changeSummary: { it: 'Testo', en: 'x'.repeat(1001) } } }, 'it'), '');
  assert.equal(noticeChangeSummary({ notice: { changeSummary: ['not', 'a', 'summary'] } }), '');
});

test('notice version rows, effective class, status and gate semantics across all classes', async t => {
  useNoticeUrl(t, NOTICE_URL);
  const opened = await openSqliteTestDb();
  t.after(opened.close);
  const { db } = opened;
  const at = '2026-12-01T10:00:00.000Z';
  const userId = randomUUID();
  await db.run(`INSERT INTO users (id, email, name, password_hash, password_algo, created_at)
    VALUES (?, ?, ?, 'synthetic', 'scrypt', ?)`,
  userId, 'status@example.invalid', 'Synthetic user', at);
  const user = { id: userId, language: 'en' };

  // No approved notice: stable empty status, no enforcement and nothing to acknowledge.
  for (const config of [makeConfig({ incomplete: true }), makeConfig({ state: 'pending-legal-review' }), makeConfig({ state: 'example' })]) {
    assert.deepEqual(await noticeStatusForUser(db, config, user), {
      version: null, changeClass: null, summary: '', requiresAck: false, acknowledged: false,
    });
    assert.equal(await privacyReackGate(db, config, user), null);
    await assert.rejects(() => acknowledgePrivacyNotice(db, config, user, { version: '2.0-synthetic', acknowledge: true }),
      error => error.status === 503 && error.code === 'PRIVACY_NOTICE_UNAVAILABLE');
  }
  assert.deepEqual(await versionRows(db), []);
  assert.deepEqual(await ackRows(db), []);

  // Editorial and non-substantial changes do not block normal use.
  for (const [index, changeClass] of ['editorial', 'non_substantial'].entries()) {
    const version = `2.${index}-${changeClass}`;
    const config = makeConfig({ changeClass, version, summary: { it: 'Sintesi', en: 'Synthetic summary' } });
    const status = await noticeStatusForUser(db, config, user, { language: 'it' });
    assert.deepEqual(status, { version, changeClass, summary: 'Sintesi', requiresAck: false, acknowledged: false });
    assert.equal(await privacyReackGate(db, config, user), null);
    const [row] = await db.all('SELECT * FROM privacy_notice_versions WHERE version = ?', version);
    assert.equal(row.change_class, changeClass);
    assert.equal(row.requires_reack, 0);
    assert.equal(row.summary, '{"it":"Sintesi","en":"Synthetic summary"}');
  }

  // Substantial requires acknowledgement; the version row is written once.
  const substantial = makeConfig({ changeClass: 'substantial', version: '2.2-substantial', summary: 'Synthetic substantial change' });
  const pending = await noticeStatusForUser(db, substantial, user);
  assert.deepEqual(pending, {
    version: '2.2-substantial', changeClass: 'substantial', summary: 'Synthetic substantial change',
    requiresAck: true, acknowledged: false,
  });
  assert.deepEqual(await privacyReackGate(db, substantial, user), {
    status: 409, code: 'PRIVACY_NOTICE_REACK_REQUIRED',
    message: 'Acknowledge the updated privacy notice to continue.',
  });
  // An existing row for the same version is never rewritten, and the gate still
  // enforces the current configured class (a stale row cannot loosen it).
  await ensureNoticeVersion(db, makeConfig({ changeClass: 'editorial', version: '2.2-substantial' }), { at });
  const [row] = await db.all('SELECT * FROM privacy_notice_versions WHERE version = ?', '2.2-substantial');
  assert.equal(row.change_class, 'substantial');
  assert.equal(row.requires_reack, 1);
  // Even a stale editorial row for a reused version cannot bypass the current class.
  await db.run(`INSERT INTO privacy_notice_versions
    (version, change_class, summary, requires_reack, recorded_by, recorded_at, content_hash)
    VALUES ('2.3-reused', 'editorial', '', 0, 'privacy-config', ?, NULL)`, at);
  const reused = makeConfig({ changeClass: 'substantial', version: '2.3-reused' });
  assert.equal((await privacyReackGate(db, reused, user)).code, 'PRIVACY_NOTICE_REACK_REQUIRED');
  assert.equal((await noticeStatusForUser(db, reused, user)).changeClass, 'substantial');
  // The earlier editorial row stays untouched when the same version is ensured again.
  await ensureNoticeVersion(db, reused, { at: '2026-12-02T10:00:00.000Z' });
  const [staleRow] = await db.all("SELECT * FROM privacy_notice_versions WHERE version = '2.3-reused'");
  assert.equal(staleRow.change_class, 'editorial');
  assert.equal(staleRow.requires_reack, 0);

  // Explicit acknowledgement clears the gate for that user/version and preserves
  // the history plus one authentication event.
  const acknowledged = await acknowledgePrivacyNotice(db, substantial, user, {
    version: '2.2-substantial', acknowledge: true,
  }, { ip: '127.0.0.1', userAgent: 'Synthetic browser' });
  assert.deepEqual(acknowledged, {
    version: '2.2-substantial', changeClass: 'substantial', summary: 'Synthetic substantial change',
    requiresAck: true, acknowledged: true,
  });
  assert.equal(await privacyReackGate(db, substantial, user), null);
  const acked = await ackRows(db);
  assert.equal(acked.filter(item => item.user_id === userId && item.notice_version === '2.2-substantial').length, 1);
  assert.equal(acked.find(item => item.notice_version === '2.2-substantial').method, 'reack');
  const events = await ackEvents(db);
  assert.equal(events.length, 1);
  assert.deepEqual(JSON.parse(events[0].detail_json), {
    notice_url: NOTICE_URL, notice_version: '2.2-substantial', source: 'reack',
  });

  // new_consent is distinct: it is never a generic notice acknowledgement.
  const consent = makeConfig({ changeClass: 'new_consent', version: '3.0-consent' });
  assert.deepEqual(await noticeStatusForUser(db, consent, user), {
    version: '3.0-consent', changeClass: 'new_consent', summary: '', requiresAck: false, acknowledged: false,
    consent: { version: '3.0-consent', purpose: null, summary: '', state: 'pending', valid: false },
  });
  assert.equal((await privacyReackGate(db, consent, user)).code, 'PRIVACY_CONSENT_REQUIRED');
  const beforeAcks = (await ackRows(db)).length, beforeEvents = (await ackEvents(db)).length;
  await assert.rejects(() => acknowledgePrivacyNotice(db, consent, user, { version: '3.0-consent', acknowledge: true }),
    error => error.status === 409 && error.code === 'PRIVACY_CONSENT_REQUIRED');
  assert.equal((await ackRows(db)).length, beforeAcks);
  assert.equal((await ackEvents(db)).length, beforeEvents);
  const [consentRow] = await db.all("SELECT * FROM privacy_notice_versions WHERE version = '3.0-consent'");
  assert.equal(consentRow.change_class, 'new_consent');
  assert.equal(consentRow.requires_reack, 0);

  // Missing or unknown class fails closed as substantial.
  for (const [index, changeClass] of ['absent', 'mystery'].entries()) {
    const config = makeConfig({ changeClass, version: `4.${index}-unclassified` });
    const status = await noticeStatusForUser(db, config, user);
    assert.equal(status.changeClass, 'substantial');
    assert.equal(status.requiresAck, true);
    assert.equal((await privacyReackGate(db, config, user)).code, 'PRIVACY_NOTICE_REACK_REQUIRED');
    const [stored] = await db.all('SELECT * FROM privacy_notice_versions WHERE version = ?', `4.${index}-unclassified`);
    assert.equal(stored.change_class, 'substantial');
    assert.equal(stored.requires_reack, 1);
  }

  // Input validation on the acknowledgement writer itself.
  await assert.rejects(() => insertNoticeAcknowledgement(db, { userId, version: '', method: 'reack' }), /version/i);
  await assert.rejects(() => insertNoticeAcknowledgement(db, { userId: '', version: '2.2-substantial', method: 'reack' }), /user id/i);
  await assert.rejects(() => insertNoticeAcknowledgement(db, { userId, version: '2.2-substantial', method: 'guessed' }), /method/i);
  // A repeated insert is idempotent and returns no row.
  assert.deepEqual(await insertNoticeAcknowledgement(db, { userId, version: '2.2-substantial', method: 'reack' }),
    { inserted: false, id: null });
});

test('backfill records only evidenced legacy acknowledgements, dry-run first, without inventing versions', async t => {
  const opened = await openSqliteTestDb();
  t.after(opened.close);
  const { db } = opened;
  const at = '2026-10-01T10:00:00.000Z';
  const user1 = randomUUID(), user2 = randomUUID();
  for (const [id, email] of [[user1, 'one@example.invalid'], [user2, 'two@example.invalid']]) {
    await db.run(`INSERT INTO users (id, email, name, password_hash, password_algo, created_at)
      VALUES (?, ?, ?, 'synthetic', 'scrypt', ?)`, id, email, 'Synthetic user', at);
  }
  const event = (id, userId, outcome, detail, createdAt, eventName = 'privacy_notice_acknowledged') =>
    db.run(`INSERT INTO auth_events (id, user_id, event, outcome, ip, user_agent, detail_json, created_at)
      VALUES (?, ?, ?, ?, NULL, NULL, ?, ?)`, id, userId, eventName, outcome, detail, createdAt);
  const e1 = randomUUID(), e2 = randomUUID(), e3 = randomUUID();
  await event(e1, user1, 'success', JSON.stringify({ notice_version: '1.0-legacy' }), '2026-10-02T10:00:00.000Z');
  await event(e2, user1, 'success', JSON.stringify({ notice_version: '1.0-legacy' }), '2026-10-01T10:00:00.000Z');
  await event(e3, user1, 'success', JSON.stringify({ notice_version: '2.0-existing' }), '2026-10-03T10:00:00.000Z');
  await event(randomUUID(), user2, 'success', JSON.stringify({ source: 'activation' }), '2026-10-04T10:00:00.000Z');
  await event(randomUUID(), user1, 'success', '{broken', '2026-10-05T10:00:00.000Z');
  await event(randomUUID(), user2, 'success', JSON.stringify({ notice_version: '9.9-no-date' }), 'not-a-date');
  await event(randomUUID(), user2, 'failure', JSON.stringify({ notice_version: '8.8-failure' }), '2026-10-06T10:00:00.000Z');
  await event(randomUUID(), null, 'success', JSON.stringify({ notice_version: '7.7-anonymous' }), '2026-10-07T10:00:00.000Z');
  await event(randomUUID(), user1, 'success', JSON.stringify({ notice_version: '6.6-other-event' }), '2026-10-08T10:00:00.000Z', 'login.success');
  // Existing activation evidence must win over a backfill duplicate.
  await insertNoticeAcknowledgement(db, {
    userId: user1, version: '2.0-existing', method: 'activation', at: '2026-10-03T10:00:00.000Z',
  });

  const dry = await backfillPrivacyNoticeAcknowledgements(db);
  assert.deepEqual(dry, {
    scanned: 6, eligible: 3, existing: 1, inserted: 0, wouldInsert: 1, skipped: 3, applied: false,
  });
  assert.equal((await ackRows(db)).length, 1);
  assert.deepEqual(await versionRows(db), []);

  const applied = await backfillPrivacyNoticeAcknowledgements(db, { apply: true });
  assert.deepEqual(applied, {
    scanned: 6, eligible: 3, existing: 1, inserted: 1, wouldInsert: 1, skipped: 3, applied: true,
  });
  const rows = await ackRows(db);
  assert.equal(rows.length, 2);
  const backfilled = rows.find(row => row.notice_version === '1.0-legacy');
  assert.equal(backfilled.user_id, user1);
  assert.equal(backfilled.method, 'migration');
  assert.equal(backfilled.acknowledged_at, '2026-10-01T10:00:00.000Z');
  assert.equal(rows.find(row => row.notice_version === '2.0-existing').method, 'activation');
  // No row was invented for missing version, bad timestamp, failure, anonymous or other event rows.
  for (const forbidden of ['9.9-no-date', '8.8-failure', '7.7-anonymous', '6.6-other-event']) {
    assert.equal(rows.some(row => row.notice_version === forbidden), false, forbidden);
  }
  assert.deepEqual(await versionRows(db), []);

  const repeated = await backfillPrivacyNoticeAcknowledgements(db, { apply: true });
  assert.equal(repeated.inserted, 0);
  assert.equal(repeated.wouldInsert, 0);
  assert.equal(repeated.existing, 2);
  assert.equal((await ackRows(db)).length, 2);
});

test('activation records an acknowledgement row with source evidence only when a real version was supplied', async t => {
  useNoticeUrl(t, NOTICE_URL);
  const opened = await openTestDb();
  t.after(opened.close);
  const { db } = opened;
  const site = await createSite(db, { code: 'ACT-A', name: 'Synthetic activation site' });
  const { users } = await authFixture(db, site);
  await changePermission(db, 'grant', INVITATION_PERMISSION, users.owner.email);
  const invite = async email => {
    const token = randomBytes(32).toString('base64url');
    const now = new Date();
    await db.run(`INSERT INTO invitations
      (id, email, token_hash, created_by, created_at, expires_at, locale, delivery_status, delivery_attempts)
      VALUES (?, ?, ?, ?, ?, ?, 'en', 'sent', 1)`,
    randomUUID(), email, tokenHash(token), users.owner.id, now.toISOString(),
    new Date(now.getTime() + 3600_000).toISOString());
    return readInvitation(db, token);
  };
  const password = 'Synthetic-chosen-password!';
  const config = makeConfig({ changeClass: 'substantial', version: '2.0-synthetic' });

  const acked = await invite('acked-invitee@example.invalid');
  const first = await activateInvitation(db, acked, password, password, {
    noticeAcknowledged: true, noticeVersion: '2.0-synthetic', ip: '127.0.0.1', userAgent: 'Synthetic browser',
  });
  const [row] = await db.all('SELECT * FROM privacy_notice_acknowledgements WHERE user_id = ?', first.user.id);
  assert.equal(row.notice_version, '2.0-synthetic');
  assert.equal(row.method, 'activation');
  assert.ok(Number.isFinite(Date.parse(row.acknowledged_at)));
  const [event] = await db.all("SELECT * FROM auth_events WHERE event = 'privacy_notice_acknowledged' AND user_id = ?", first.user.id);
  assert.deepEqual(JSON.parse(event.detail_json), {
    notice_url: NOTICE_URL, notice_version: '2.0-synthetic', source: 'activation',
  });
  assert.equal(await privacyReackGate(db, config, first.user), null);
  assert.equal((await noticeStatusForUser(db, config, first.user)).acknowledged, true);

  // Activation without the checkbox records neither a row nor an event.
  const skipped = await invite('skipped-invitee@example.invalid');
  const second = await activateInvitation(db, skipped, password, password, {});
  assert.deepEqual(await db.all('SELECT * FROM privacy_notice_acknowledgements WHERE user_id = ?', second.user.id), []);
  assert.deepEqual(await db.all("SELECT * FROM auth_events WHERE event = 'privacy_notice_acknowledged' AND user_id = ?", second.user.id), []);
  assert.equal((await privacyReackGate(db, config, second.user)).code, 'PRIVACY_NOTICE_REACK_REQUIRED');

  // A missing version is never invented into the acknowledgement table.
  const blank = await invite('blank-version@example.invalid');
  const third = await activateInvitation(db, blank, password, password, {
    noticeAcknowledged: true, noticeVersion: '   ',
  });
  assert.deepEqual(await db.all('SELECT * FROM privacy_notice_acknowledgements WHERE user_id = ?', third.user.id), []);
  const [blankEvent] = await db.all("SELECT * FROM auth_events WHERE event = 'privacy_notice_acknowledged' AND user_id = ?", third.user.id);
  assert.equal(JSON.parse(blankEvent.detail_json).notice_version, null);
  // The activation page remains usable and carries the current notice version.
  const html = activationPage({ locale: 'en', showForm: true, noticeVersion: '2.0-synthetic' });
  assert.match(html, /name="notice_version" value="2\.0-synthetic"/);
  assert.match(html, /name="notice_acknowledged"/);
});

// ---------------------------------------------------------------------------
// HTTP: the gate, the re-acknowledgement API, and security continuity.
test('pending substantial re-acknowledgement blocks domain, admin, import, export and assistant APIs for every role', async t => {
  const f = await httpFixture(t, makeConfig({
    changeClass: 'substantial', summary: { it: 'Aggiunta sintetica.', en: 'Synthetic addition.' },
  }));
  const statusShape = { version: '2.0-synthetic', changeClass: 'substantial', summary: 'Synthetic addition.', requiresAck: true, acknowledged: false };
  for (const role of ['owner', 'editor', 'verifier', 'viewer']) {
    const response = await f.request('/api/sites', { cookie: f.cookies[role] });
    assert.equal(response.status, 409, role);
    assert.equal(response.body.code, 'PRIVACY_NOTICE_REACK_REQUIRED');
    assert.deepEqual(Object.keys(response.body).sort(), ['code', 'error']);
    const status = await f.request('/api/privacy/notice', { cookie: f.cookies[role] });
    assert.equal(status.status, 200);
    assert.deepEqual(status.body, statusShape, role);
    const localized = await f.request('/api/privacy/notice?lang=it', { cookie: f.cookies[role] });
    assert.equal(localized.body.summary, 'Aggiunta sintetica.');
  }
  const owner = { cookie: f.cookies.owner };
  const blocked = [
    ['GET', '/api/sites'],
    ['GET', `/api/tasks?site_id=${f.site.id}`],
    ['POST', '/api/tasks', { siteId: f.site.id, title: 'Bypass task', executor: 'Example editor', verifier: 'Example verifier', executor_id: f.users.editor.id, verifier_id: f.users.verifier.id }],
    ['POST', '/api/sites', { code: 'BYPASS', name: 'Bypass site' }],
    ['GET', `/api/report?site_id=${f.site.id}`],
    ['GET', `/api/dashboard?site_id=${f.site.id}`],
    ['GET', `/api/reporting/overview`],
    ['GET', `/api/import-mappings?site_id=${f.site.id}`],
    ['PUT', '/api/import-mappings', { site_id: f.site.id, family: 'wbs', mapping: {} }],
    ['GET', '/api/import/template?family=wbs'],
    ['POST', '/api/import/preview', { site_id: f.site.id, family: 'wbs' }],
    ['GET', `/api/sites/${f.site.id}/evidence-export`],
    ['GET', `/api/assistant/usage?site_id=${f.site.id}`],
    ['POST', '/api/assistant/chat', { site_id: f.site.id, messages: [{ role: 'user', content: 'Synthetic' }] }],
    ['GET', `/api/audit-events?site_id=${f.site.id}`],
    ['POST', '/api/admin/invitations', { email: 'blocked@example.invalid', locale: 'en' }],
    ['PUT', `/api/sites/${f.site.id}/assistant`, { enabled: true }],
  ];
  // PostgreSQL returns numeric counts as strings; normalize before comparing.
  const countRows = async table => Number((await f.db.get(`SELECT count(*) AS count FROM ${table}`)).count);
  const eventsBefore = await countRows('auth_events');
  const tasksBefore = await countRows('tasks');
  const sitesBefore = await countRows('sites');
  for (const [method, path, body] of blocked) {
    const response = await f.request(path, { ...owner, method, ...(body === undefined ? {} : { body }) });
    assert.equal(response.status, 409, `${method} ${path}`);
    assert.equal(response.body.code, 'PRIVACY_NOTICE_REACK_REQUIRED', `${method} ${path}`);
    const text = JSON.stringify(response.body);
    for (const privateValue of ['Synthetic private site alpha', 'Synthetic private task alpha', f.users.owner.email, 'synthetic-chosen']) {
      assert.equal(text.includes(privateValue), false, `${method} ${path} leaked ${privateValue}`);
    }
  }
  assert.equal(f.mail.length, 0);
  assert.equal(await countRows('tasks'), tasksBefore);
  assert.equal(await countRows('sites'), sitesBefore);
  assert.equal(await countRows('invitations'), 0);
  assert.equal(await countRows('auth_events'), eventsBefore);
  assert.equal(await countRows('privacy_notice_acknowledgements'), 0);
});

test('security continuity stays available while the notice gate is pending', async t => {
  const f = await httpFixture(t);
  const owner = { cookie: f.cookies.owner };

  // Login, session identity, logout, preferences, recovery, notice pages, health and static shell.
  const login = await f.request('/api/auth/login', { method: 'POST', body: { email: f.users.owner.email, password: PASSWORD } });
  assert.equal(login.status, 200);
  const tempCookie = login.headers['set-cookie'].split(';')[0];
  assert.equal((await f.request('/api/auth/me', { cookie: tempCookie })).status, 200);
  const pref = await f.request('/api/auth/me/preferences', { method: 'PATCH', cookie: tempCookie, body: { language: 'it' } });
  assert.equal(pref.status, 200);
  assert.equal((await f.request('/api/auth/logout', { method: 'POST', cookie: tempCookie })).status, 200);
  assert.equal((await f.request('/api/auth/me', { cookie: tempCookie })).status, 401);

  const forgot = await f.request('/api/auth/forgot', { method: 'POST', body: { email: f.users.owner.email, language: 'en' } });
  assert.equal(forgot.status, 202);
  assert.equal(f.mail.length, 1);

  for (const path of ['/privacy?lang=en', '/cookie-policy?lang=en', '/api/notice-status', '/api/health', '/app.mjs']) {
    const response = await f.request(path, { ...owner });
    assert.ok([200, 304].includes(response.status), `${path}: ${response.status}`);
  }
  for (const [method, path, body] of [
    ['GET', '/api/privacy/notice'],
    ['GET', '/api/auth/me'],
    ['PATCH', '/api/auth/me/preferences', { language: 'en' }],
  ]) {
    const response = await f.request(path, { ...owner, method, ...(body === undefined ? {} : { body }) });
    assert.equal(response.status, 200, `${method} ${path}`);
  }

  // Password change on a fresh login rotates the session and still works while pending.
  const relogin = await f.request('/api/auth/login', { method: 'POST', body: { email: f.users.viewer.email, password: PASSWORD } });
  assert.equal(relogin.status, 200);
  const viewerCookie = relogin.headers['set-cookie'].split(';')[0];
  const newPassword = 'Different-synthetic-password!';
  const changed = await f.request('/api/auth/password', {
    method: 'POST', cookie: viewerCookie,
    body: { current_password: PASSWORD, new_password: newPassword },
  });
  assert.equal(changed.status, 200);
  const rotated = changed.headers['set-cookie'].split(';')[0];
  assert.equal((await f.request('/api/auth/me', { cookie: rotated })).status, 200);
  const oldLogin = await f.request('/api/auth/login', { method: 'POST', body: { email: f.users.viewer.email, password: PASSWORD } });
  assert.equal(oldLogin.status, 401);
  const newLogin = await f.request('/api/auth/login', { method: 'POST', body: { email: f.users.viewer.email, password: newPassword } });
  assert.equal(newLogin.status, 200);
  // The rotated session still hits the notice gate on domain data.
  assert.equal((await f.request('/api/sites', { cookie: rotated })).body.code, 'PRIVACY_NOTICE_REACK_REQUIRED');

  // Unauthenticated notice status and acknowledgement are rejected without leaking data.
  assert.equal((await f.request('/api/privacy/notice')).status, 401);
  assert.equal((await f.request('/api/privacy/notice/ack', { method: 'POST', body: { version: '2.0-synthetic', acknowledge: true } })).status, 401);
});

test('re-acknowledgement validates the exact current version and explicit acknowledgement, is idempotent and changes no roles, sites or data', async t => {
  const f = await httpFixture(t, makeConfig({
    changeClass: 'substantial', version: '2.0-synthetic', summary: { it: 'Sintesi sintetica.', en: 'Synthetic summary.' },
  }));
  const status = await f.request('/api/privacy/notice', { cookie: f.cookies.owner });
  assert.equal(status.body.version, '2.0-synthetic');
  const membershipsBefore = await f.db.all('SELECT site_id, user_id, role FROM site_members ORDER BY site_id, user_id');
  const siteBefore = await f.db.get('SELECT id, code, name FROM sites WHERE id = ?', f.site.id);
  const taskBefore = await f.db.get('SELECT id, title, status FROM tasks WHERE id = ?', f.task.id);

  const owner = { cookie: f.cookies.owner };
  for (const [body, expectedStatus, expectedCode] of [
    [{ version: '0.9-stale', acknowledge: true }, 409, 'PRIVACY_NOTICE_CHANGED'],
    [{ version: '2.0-synthetic', acknowledge: false }, 400, 'PRIVACY_NOTICE_ACKNOWLEDGEMENT_REQUIRED'],
    [{ version: '2.0-synthetic', acknowledge: 'true' }, 400, 'PRIVACY_NOTICE_ACKNOWLEDGEMENT_REQUIRED'],
    [{ version: '2.0-synthetic', acknowledge: 1 }, 400, 'PRIVACY_NOTICE_ACKNOWLEDGEMENT_REQUIRED'],
    [{ version: '2.0-synthetic' }, 400, 'PRIVACY_NOTICE_ACKNOWLEDGEMENT_REQUIRED'],
    [{ acknowledge: true }, 409, 'PRIVACY_NOTICE_CHANGED'],
    [{ version: '  ', acknowledge: true }, 409, 'PRIVACY_NOTICE_CHANGED'],
  ]) {
    const response = await f.request('/api/privacy/notice/ack', { ...owner, method: 'POST', body });
    assert.equal(response.status, expectedStatus, JSON.stringify(body));
    assert.equal(response.body.code, expectedCode, JSON.stringify(body));
  }
  assert.equal((await ackRows(f.db)).length, 0);
  assert.equal((await ackEvents(f.db)).length, 0);
  assert.equal((await f.request('/api/sites', owner)).status, 409);

  // Every authentication/role flow is gated until that user acknowledges the current version.
  for (const role of ['owner', 'editor', 'verifier', 'viewer']) {
    const cookie = { cookie: f.cookies[role] };
    assert.equal((await f.request('/api/sites', cookie)).status, 409, role);
    const response = await f.request('/api/privacy/notice/ack', {
      ...cookie, method: 'POST', body: { version: '2.0-synthetic', acknowledge: true },
    });
    assert.equal(response.status, 200, role);
    assert.deepEqual(response.body, {
      version: '2.0-synthetic', changeClass: 'substantial', summary: 'Synthetic summary.',
      requiresAck: true, acknowledged: true,
    });
    assert.equal((await f.request('/api/sites', cookie)).status, 200, role);
    // Repeating the same acknowledgement is idempotent: same response, no duplicate row/event.
    const eventsAfterFirst = (await ackEvents(f.db)).length;
    const repeat = await f.request('/api/privacy/notice/ack', {
      ...cookie, method: 'POST', body: { noticeVersion: '2.0-synthetic', acknowledged: true },
    });
    assert.equal(repeat.status, 200, role);
    assert.equal(repeat.body.acknowledged, true);
    assert.equal((await ackEvents(f.db)).length, eventsAfterFirst, role);
  }
  const rows = await ackRows(f.db);
  assert.equal(rows.length, 4);
  for (const role of ['owner', 'editor', 'verifier', 'viewer']) {
    const row = rows.find(item => item.user_id === f.users[role].id);
    assert.ok(row, role);
    assert.equal(row.notice_version, '2.0-synthetic');
    assert.equal(row.method, 'reack');
    assert.ok(Number.isFinite(Date.parse(row.acknowledged_at)));
  }
  const events = await ackEvents(f.db);
  assert.equal(events.length, 4);
  for (const event of events) {
    const detail = JSON.parse(event.detail_json);
    assert.equal(detail.notice_url, NOTICE_URL);
    assert.equal(detail.notice_version, '2.0-synthetic');
    assert.equal(detail.source, 'reack');
  }
  // No role, membership, site or data changed by acknowledging.
  assert.deepEqual(await f.db.all('SELECT site_id, user_id, role FROM site_members ORDER BY site_id, user_id'), membershipsBefore);
  assert.deepEqual(await f.db.get('SELECT id, code, name FROM sites WHERE id = ?', f.site.id), siteBefore);
  assert.deepEqual(await f.db.get('SELECT id, title, status FROM tasks WHERE id = ?', f.task.id), taskBefore);
  assert.equal(rows.every(row => Object.keys(row).sort().join(',') === 'acknowledged_at,id,method,notice_version,user_id'), true);
});

test('editorial and non-substantial changes do not block use; new_consent and unclassified changes fail closed', async t => {
  for (const changeClass of ['editorial', 'non_substantial']) {
    const f = await httpFixture(t, makeConfig({ changeClass, version: `2.0-${changeClass}` }));
    for (const role of ['owner', 'editor', 'verifier', 'viewer']) {
      const response = await f.request('/api/sites', { cookie: f.cookies[role] });
      assert.equal(response.status, 200, `${changeClass}/${role}`);
    }
    const status = await f.request('/api/privacy/notice', { cookie: f.cookies.owner });
    assert.equal(status.body.changeClass, changeClass);
    assert.equal(status.body.requiresAck, false);
    assert.equal(status.body.acknowledged, false);
    const [row] = await versionRows(f.db);
    assert.equal(row.change_class, changeClass);
    assert.equal(Number(row.requires_reack), 0);
  }

  const consent = await httpFixture(t, makeConfig({ changeClass: 'new_consent', version: '3.0-consent' }));
  const owner = { cookie: consent.cookies.owner };
  const status = await consent.request('/api/privacy/notice', owner);
  assert.equal(status.body.changeClass, 'new_consent');
  assert.equal(status.body.requiresAck, false);
  const blocked = await consent.request('/api/sites', owner);
  assert.equal(blocked.status, 409);
  assert.equal(blocked.body.code, 'PRIVACY_CONSENT_REQUIRED');
  const ack = await consent.request('/api/privacy/notice/ack', {
    ...owner, method: 'POST', body: { version: '3.0-consent', acknowledge: true },
  });
  assert.equal(ack.status, 409);
  assert.equal(ack.body.code, 'PRIVACY_CONSENT_REQUIRED');
  assert.equal((await ackRows(consent.db)).length, 0);
  assert.equal((await ackEvents(consent.db)).length, 0);

  for (const changeClass of ['absent', 'mystery']) {
    const f = await httpFixture(t, makeConfig({ changeClass, version: `4.0-${changeClass}` }));
    const ownerCookie = { cookie: f.cookies.owner };
    const statusResponse = await f.request('/api/privacy/notice', ownerCookie);
    assert.equal(statusResponse.body.changeClass, 'substantial');
    assert.equal(statusResponse.body.requiresAck, true);
    const blocked = await f.request('/api/sites', ownerCookie);
    assert.equal(blocked.status, 409);
    assert.equal(blocked.body.code, 'PRIVACY_NOTICE_REACK_REQUIRED');
    const ackResponse = await f.request('/api/privacy/notice/ack', {
      ...ownerCookie, method: 'POST', body: { version: `4.0-${changeClass}`, acknowledge: true },
    });
    assert.equal(ackResponse.status, 200);
    assert.equal(ackResponse.body.acknowledged, true);
    assert.equal((await f.request('/api/sites', ownerCookie)).status, 200);
    const [row] = await versionRows(f.db);
    assert.equal(row.change_class, 'substantial');
    assert.equal(Number(row.requires_reack), 1);
  }

  // An inactive or incomplete notice preserves normal use and refuses acknowledgement.
  const inactive = await httpFixture(t, makeConfig({ incomplete: true }));
  const inactiveOwner = { cookie: inactive.cookies.owner };
  assert.equal((await inactive.request('/api/sites', inactiveOwner)).status, 200);
  assert.deepEqual((await inactive.request('/api/privacy/notice', inactiveOwner)).body, {
    version: null, changeClass: null, summary: '', requiresAck: false, acknowledged: false,
  });
  const unavailable = await inactive.request('/api/privacy/notice/ack', {
    ...inactiveOwner, method: 'POST', body: { version: '2.0-synthetic', acknowledge: true },
  });
  assert.equal(unavailable.status, 503);
  assert.equal(unavailable.body.code, 'PRIVACY_NOTICE_UNAVAILABLE');
  assert.deepEqual(await versionRows(inactive.db), []);
  assert.deepEqual(await ackRows(inactive.db), []);
});

// ---------------------------------------------------------------------------
// UI, service worker and offline queue.
const uiSource = await readFile(new URL('../app/app.mjs', import.meta.url), 'utf8');
const uiStyles = await readFile(new URL('../app/styles.css', import.meta.url), 'utf8');
const uiShell = await readFile(new URL('../app/index.html', import.meta.url), 'utf8');
const swSource = await readFile(new URL('../app/sw.js', import.meta.url), 'utf8');
const offlineSource = await readFile(new URL('../app/offline.mjs', import.meta.url), 'utf8');

function bannerUi(language = 'en') {
  const start = uiSource.indexOf('function renderPrivacyBanner() {');
  const end = uiSource.indexOf('\nfunction renderChrome() {', start);
  assert.ok(start >= 0 && end > start);
  const source = uiSource.slice(start, end);
  const banner = { hidden: true, innerHTML: '' };
  const context = {
    language,
    session: { password_change_required: false },
    loading: false,
    offline: false,
    privacyNotice: null,
    $: selector => (selector === '#privacy-reack-banner' ? banner : null),
    t: key => messages[language][key] || key,
    esc: value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]),
    button: (label, command) => `<button data-command="${command}">${messages[language][label] || label}</button>`,
    privacyNoticeBlocked: status => Boolean(status && (status.changeClass === 'new_consent'
      ? !(status?.consent?.valid === true && status?.consent?.state === 'granted')
      : (status.requiresAck === true && status.acknowledged !== true))),
  };
  context.privacyNoticePending = () => Boolean(context.session && !context.session.password_change_required
    && (!context.privacyNotice || context.privacyNoticeBlocked(context.privacyNotice)));
  const vmContext = createContext(context);
  runInContext(source, vmContext);
  return { context, banner, render: () => runInContext('renderPrivacyBanner()', vmContext) };
}

test('blocking banner renders version, summary, checkbox, notice link and security actions in IT and EN', () => {
  for (const language of ['it', 'en']) {
    const ui = bannerUi(language);
    ui.context.privacyNotice = {
      version: '2.0-synthetic', changeClass: 'substantial', summary: 'Added <b>synthetic</b> detail.',
      requiresAck: true, acknowledged: false,
    };
    ui.render();
    const html = ui.banner.innerHTML;
    assert.equal(ui.banner.hidden, false, language);
    assert.match(html, /role="region"/);
    assert.match(html, /aria-labelledby="privacy-reack-title"/);
    assert.match(html, /<h1 id="privacy-reack-title">/);
    assert.ok(html.includes(messages[language].privacyReackTitle));
    assert.ok(html.includes(messages[language].privacyReackIntro));
    assert.ok(html.includes('2.0-synthetic'));
    assert.ok(html.includes('Added &lt;b&gt;synthetic&lt;/b&gt; detail.'));
    assert.ok(html.includes('<input type="checkbox" name="acknowledge" aria-required="true">'));
    assert.ok(html.includes(messages[language].privacyReackCheckbox));
    assert.ok(html.includes(messages[language].privacyReackSubmit));
    assert.ok(html.includes(`/privacy?lang=${language}`));
    assert.ok(html.includes('data-command="change-password"'));
    assert.ok(html.includes('data-command="logout"'));
    assert.ok(html.includes(messages[language].privacyReackSecurity));
    assert.ok(html.includes('id="privacy-reack-form"'));

    ui.context.privacyNotice = { ...ui.context.privacyNotice, acknowledged: true };
    ui.render();
    assert.equal(ui.banner.hidden, true, language);
    assert.equal(ui.banner.innerHTML, '');
  }
  assert.equal(messages.it.privacyReackCheckbox, 'Ho preso visione');
  assert.equal(messages.en.privacyReackCheckbox, 'I acknowledge');
  for (const key of [
    'privacyReackTitle', 'privacyReackIntro', 'privacyReackVersionLabel', 'privacyReackSummaryLabel',
    'privacyReackLink', 'privacyReackCheckbox', 'privacyReackCheckboxRequired', 'privacyReackSubmit',
    'privacyReackDone', 'privacyReackOffline', 'privacyReackSecurity', 'privacyConsentTitle',
    'privacyConsentBody', 'privacyReackRequired', 'privacyNoticeChanged', 'privacyAckRequired',
    'privacyConsentRequired', 'privacyNoticeCurrentLabel', 'privacyNoticeClassLabel',
    'noticeClass_editorial', 'noticeClass_non_substantial', 'noticeClass_substantial', 'noticeClass_new_consent',
  ]) {
    assert.equal(typeof messages.it[key], 'string', `it: ${key}`);
    assert.equal(typeof messages.en[key], 'string', `en: ${key}`);
    assert.ok(messages.it[key].trim().length > 0 && messages.en[key].trim().length > 0, key);
    assert.notEqual(messages.it[key], messages.en[key], key);
  }
});

test('banner fails closed offline or without a status, and keeps new consent separate without a bundled checkbox', () => {
  const ui = bannerUi('en');
  ui.context.offline = true;
  ui.render();
  assert.equal(ui.banner.hidden, false);
  assert.ok(ui.banner.innerHTML.includes(messages.en.privacyReackOffline));
  assert.ok(!ui.banner.innerHTML.includes('type="checkbox"'));
  assert.ok(ui.banner.innerHTML.includes('/privacy?lang=en'));
  assert.ok(ui.banner.innerHTML.includes('data-command="logout"'));

  ui.context.offline = false;
  ui.render();
  assert.ok(ui.banner.innerHTML.includes(messages.en.privacyReackIntro));
  assert.ok(!ui.banner.innerHTML.includes('type="checkbox"'));

  // A new_consent status without valid operator consent metadata fails closed:
  // no checkbox and no form are offered, so nothing can be granted or bundled.
  ui.context.privacyNotice = {
    version: '3.0-consent', changeClass: 'new_consent', summary: '', requiresAck: false, acknowledged: false,
    consent: { version: '3.0-consent', purpose: null, summary: '', state: 'pending', valid: false },
  };
  ui.render();
  const html = ui.banner.innerHTML;
  assert.ok(html.includes(messages.en.privacyConsentTitle));
  assert.ok(html.includes(messages.en.privacyConsentUnavailable));
  assert.ok(!html.includes('type="checkbox"'), 'separate consent must not be bundled into a notice checkbox');
  assert.ok(!html.includes('privacy-reack-form'));
  assert.ok(!html.includes('privacy-consent-form'));
  assert.ok(html.includes('/privacy?lang=en'));
  assert.ok(html.includes('data-command="change-password"'));
  assert.ok(html.includes('data-command="logout"'));
});

test('submitting the banner requires online, a checked explicit box and the exact server version, then refreshes app data', async () => {
  const start = uiSource.indexOf('async function submitPrivacyReack(form) {');
  const end = uiSource.indexOf("\ndocument.addEventListener('submit'", start);
  assert.ok(start >= 0 && end > start);
  const source = uiSource.slice(start, end);
  const calls = [], errors = [], toasts = [];
  let loaded = 0;
  const updated = {
    version: '2.0-synthetic', changeClass: 'substantial', summary: 'Synthetic summary.',
    requiresAck: true, acknowledged: true,
  };
  const context = {
    offline: false, navigator: { onLine: true }, language: 'en',
    privacyNotice: { version: '2.0-synthetic', changeClass: 'substantial', summary: 'Synthetic summary.', requiresAck: true, acknowledged: false },
    storageReady: false, offlineScope: 'scope',
    t: key => messages.en[key] || key,
    formError: (_form, error) => errors.push(messages.en[error.message] || error.message),
    toast: message => toasts.push(message),
    api: { acknowledgePrivacyNotice: async input => { calls.push(input); return updated; } },
    loadData: async () => { loaded++; },
    getMirror: async () => null,
    setMirror: async () => {},
    privacyNoticeBlocked: status => Boolean(status && (status.changeClass === 'new_consent'
      || (status.requiresAck === true && status.acknowledged !== true))),
  };
  context.privacyNoticePending = () => Boolean(context.privacyNotice && context.privacyNoticeBlocked(context.privacyNotice));
  runInContext(source, createContext(context));
  const makeForm = checked => {
    const submit = { disabled: false, isConnected: true };
    return {
      dataset: {}, isConnected: true, submit,
      querySelector: selector => (selector === 'input[name="acknowledge"]' ? { checked }
        : selector === '[type=submit]' ? submit : null),
    };
  };

  const unchecked = makeForm(false);
  await context.submitPrivacyReack(unchecked);
  assert.equal(calls.length, 0);
  assert.equal(errors.at(-1), messages.en.privacyReackCheckboxRequired);

  context.offline = true;
  const offlineForm = makeForm(true);
  await context.submitPrivacyReack(offlineForm);
  assert.equal(calls.length, 0);
  assert.equal(errors.at(-1), messages.en.privacyReackOffline);
  context.offline = false;

  const form = makeForm(true);
  await context.submitPrivacyReack(form);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].version, '2.0-synthetic');
  assert.equal(calls[0].acknowledge, true);
  assert.equal(loaded, 1);
  assert.equal(context.privacyNotice.version, updated.version);
  assert.equal(context.privacyNotice.acknowledged, true);
  assert.equal(toasts.at(-1), messages.en.privacyReackDone);
  assert.equal(form.submit.disabled, false);
  assert.equal(form.dataset.saving, undefined);

  // A stale-version rejection refreshes the displayed status instead of bypassing the gate.
  let refreshed = 0;
  context.api.acknowledgePrivacyNotice = async () => {
    throw Object.assign(new Error('stale'), { code: 'PRIVACY_NOTICE_CHANGED' });
  };
  context.api.privacyNoticeStatus = async () => {
    refreshed++;
    return { ...updated, version: '2.1-synthetic', acknowledged: false };
  };
  context.render = () => {};
  const staleForm = makeForm(true);
  await context.submitPrivacyReack(staleForm);
  assert.equal(refreshed, 1);
  assert.equal(context.privacyNotice.version, '2.1-synthetic');
});

test('controls hide domain navigation, block cached rendering and assistant, and show owner notice metadata', () => {
  assert.match(uiShell, /<section id="privacy-reack-banner"[^>]*hidden><\/section>/);
  assert.match(uiStyles, /\.privacy-reack-banner\[hidden\]\s*\{\s*display:\s*none;/);
  assert.match(uiStyles, /@media print\{[^}]*\.privacy-reack-banner/);
  assert.match(uiStyles, /\.privacy-reack-card/);
  assert.match(uiSource, /const accountReady = Boolean\(session && !session\.password_change_required && !noticePending\)/);
  assert.match(uiSource, /nav\.hidden = !accountReady && !appChromeLoading/);
  assert.match(uiSource, /#settings-button'\)\.hidden = Boolean\(session\?\.password_change_required\) \|\| !session \|\| noticePending/);
  assert.match(uiSource, /if \(session && privacyNoticePending\(\)\) \{[\s\S]{0,220}privacy-blocked-page/);
  assert.match(uiSource, /const assistantAvailable = \(\) => Boolean\(session\n  && !\(typeof privacyNoticePending === 'function' \? privacyNoticePending\(\) : false\)/);
  assert.match(uiSource, /if \(privacyNoticePending\(\)\) throw privacyNoticeError\(\)/);
  assert.match(uiSource, /if \(syncRun \|\| !navigator\.onLine \|\| !session \|\| session\.password_change_required \|\| !storageReady\) return syncRun/);
  assert.match(uiSource, /async function syncQueue\(currentDiaryId\) \{[\s\S]{0,900}freshApi\.privacyNoticeStatus\(language\)[\s\S]{0,500}if \(privacyNoticePending\(\)\) \{ render\(\); return; \}/);
  assert.match(uiSource, /if \(offline \|\| !navigator\.onLine\) \{ formError\(form, new Error\('privacyReackOffline'\)\); return; \}/);
  assert.match(uiSource, /const checked = form\.querySelector\('input\[name="acknowledge"\]'\)\?\.checked === true/);
  assert.match(uiSource, /api\.acknowledgePrivacyNotice\(\{ version, acknowledge: true \}\)/);
  assert.match(uiSource, /const noticeMeta = session && role\(\) === 'owner' && (?:typeof privacyNotice !== 'undefined' && )?privacyNotice\?\.version/);
  assert.ok(uiSource.includes("t('privacyNoticeCurrentLabel')"));
  assert.ok(uiSource.includes("t('privacyNoticeClassLabel')"));
});

test('service worker version and offline replay keep the notice gate fail-closed', async () => {
  const version = Number(/const VERSION = 'siteassistant-v15-(\d+)'/.exec(swSource)?.[1]);
  assert.ok(Number.isFinite(version) && version > 114, 'service worker cache version must move past 114');
  const snippet = swSource.slice(swSource.indexOf('const noticePending'), swSource.indexOf('async function runtime'));
  const noticePending = runInNewContext(`${snippet}; noticePending;`);
  assert.equal(noticePending(null), true);
  assert.equal(noticePending({}), true);
  assert.equal(noticePending({ privacyNotice: null }), true);
  assert.equal(noticePending({ privacyNotice: { changeClass: 'editorial', requiresAck: false, acknowledged: false } }), false);
  assert.equal(noticePending({ privacyNotice: { changeClass: 'substantial', requiresAck: true, acknowledged: false } }), true);
  assert.equal(noticePending({ privacyNotice: { changeClass: 'substantial', requiresAck: true, acknowledged: true } }), false);
  assert.equal(noticePending({ privacyNotice: { changeClass: 'new_consent', requiresAck: false, acknowledged: false } }), true);
  assert.match(swSource, /active\.session\.password_change_required \|\| noticePending\(active\)\) return fetch\(request\)/);
  assert.match(swSource, /active\.session\.password_change_required \|\| noticePending\(active\)\) return;\s+const api = createApi/);
  assert.ok(offlineSource.includes("'PRIVACY_NOTICE_REACK_REQUIRED', 'PRIVACY_CONSENT_REQUIRED'"));
  assert.match(offlineSource, /error\.status === 409[\s\S]{0,160}PRIVACY_NOTICE_REACK_REQUIRED/);

  const indexedDB = mockIndexedDB(), locks = mockLocks();
  const store = createOfflineStore({ indexedDB, locks });
  const userId = 'synthetic-user', baseUrl = 'https://example.invalid', scope = scopeFor(baseUrl, userId);
  await store.setMirror('active', { scope, baseUrl, session: { user: { id: userId } } });
  await store.enqueue({
    op_type: 'create_task', scope,
    payload: { siteId: 'synthetic-site', title: 'Synthetic task', assignee: 'Executor', reviewer: 'Verifier' },
  });
  let calls = 0;
  const api = {
    baseUrl,
    me: async () => ({ user: { id: userId } }),
    createTask: async payload => {
      calls++;
      if (calls === 1) throw new ApiError('Re-acknowledgement required', { status: 409, code: 'PRIVACY_NOTICE_REACK_REQUIRED' });
      return { ...payload, id: 'server-task' };
    },
  };
  const blocked = await store.replayOps(api, { scope, userId });
  assert.deepEqual(blocked, { confirmed: 0, failed: 0, pending: 1 });
  const [pending] = await store.listOps(scope);
  assert.equal(pending.status, 'pending', 'the gate keeps the queued operation instead of failing or dropping it');
  assert.equal(pending.error.code, 'PRIVACY_NOTICE_REACK_REQUIRED');
  assert.equal(pending.error.status, 409);
  const retried = await store.replayOps(api, { scope, userId });
  assert.deepEqual(retried, { confirmed: 1, failed: 0, pending: 0 });
  assert.equal((await store.listOps(scope)).length, 0);
});

test('a notice gate 409 keeps a queued non-idempotent diary pending and replays it after acknowledgement', async () => {
  const indexedDB = mockIndexedDB(), locks = mockLocks();
  const store = createOfflineStore({ indexedDB, locks });
  const userId = 'synthetic-user', baseUrl = 'https://example.invalid', scope = scopeFor(baseUrl, userId);
  const diary = { siteId: 'synthetic-site', date: '2026-01-02', shift: 'day', actual: 'Synthetic work' };
  await store.setMirror('active', { scope, baseUrl, session: { user: { id: userId } } });
  await store.setMirror(`state:${scope}`, { sites: [], tasks: [], diary: [], attachments: [] });
  const queued = await store.enqueue({ op_type: 'create_diary', payload: diary, scope });
  let calls = 0, reconciles = 0;
  const api = {
    baseUrl,
    me: async () => ({ user: { id: userId } }),
    listDiary: async () => { reconciles++; return []; },
    createDiary: async (payload, options) => {
      calls++;
      assert.equal(options.idempotencyKey, queued.idempotency_key);
      if (calls === 1) throw new ApiError('Re-acknowledgement required', { status: 409, code: 'PRIVACY_NOTICE_REACK_REQUIRED' });
      return { ...diary, id: 'server-diary' };
    },
  };
  const blocked = await store.replayOps(api, { scope, userId });
  assert.deepEqual(blocked, { confirmed: 0, failed: 0, pending: 1 });
  const [pending] = await store.listOps(scope);
  assert.equal(pending.status, 'pending', 'a pre-mutation notice gate rejection is not an uncertain write');
  assert.equal(pending.retries, 1);
  assert.equal(pending.error.code, 'PRIVACY_NOTICE_REACK_REQUIRED');
  assert.equal(pending.error.status, 409);
  const retried = await store.replayOps(api, { scope, userId });
  assert.deepEqual(retried, { confirmed: 1, failed: 0, pending: 0 });
  assert.equal(reconciles, 0, 'the pending diary is resubmitted, not reconciled as a lost response');
  assert.equal(calls, 2);
  assert.deepEqual(await store.listOps(scope), []);
  assert.equal((await store.confirmedCreation(scope, queued.entity_id)).id, 'server-diary');
});

test('online refresh after an offline boot without privacyNotice shows the acknowledgement form and keeps replay blocked', async () => {
  const sessionStart = uiSource.indexOf('let session = null;');
  const sessionEnd = uiSource.indexOf('// Set when the server rejects', sessionStart);
  const loadStart = uiSource.indexOf('async function loadData(');
  const syncEnd = uiSource.indexOf('async function writeOperation(', loadStart);
  const bannerStart = uiSource.indexOf('function renderPrivacyBanner() {');
  const bannerEnd = uiSource.indexOf('\nfunction renderChrome() {', bannerStart);
  assert.ok(sessionStart >= 0 && sessionEnd > sessionStart);
  assert.ok(loadStart >= 0 && syncEnd > loadStart);
  assert.ok(bannerStart >= 0 && bannerEnd > bannerStart);

  const baseUrl = 'https://example.invalid', userId = 'synthetic-user';
  const scope = scopeFor(baseUrl, userId);
  const sessionValue = { user: { id: userId, name: 'Synthetic user', language: 'en', shared_demo: false } };
  const mirror = {
    active: { scope, baseUrl, session: sessionValue },
    [`state:${scope}`]: { sites: [], tasks: [], diary: [], attachments: [] },
  };
  const banner = { hidden: true, innerHTML: '' };
  const statusReads = [], replays = [];
  let status = {
    version: '2.0-synthetic', changeClass: 'substantial', summary: 'Synthetic addition.',
    requiresAck: true, acknowledged: false,
  };
  const context = createContext({
    errorKeys: {},
    offlineScope: undefined, pendingOps: [], offline: false, storageReady: true, storageError: false,
    loadError: null, loading: true, state: { sites: [], tasks: [], diary: [], attachments: [] },
    siteId: undefined, actor: '', sessionExpiredNotice: false, deviceLockStatus: null,
    pendingLanguage: undefined, loginLanguage: undefined, language: 'en', syncRun: undefined,
    logoutPending: false, logoutKey: `logout:${baseUrl}`,
    navigator: { onLine: false },
    window: {},
    api: { baseUrl },
    freshApi: {
      me: async () => {
        if (!context.navigator.onLine) throw new ApiError('apiUnavailable');
        return sessionValue;
      },
      privacyNoticeStatus: async () => { statusReads.push(status); return status; },
      listSites: async () => [], listTasks: async () => [], listDiary: async () => [],
      listJurisdictions: async () => [], listModuleAccess: async () => [], listAttachments: async () => [],
    },
    interfaceLanguage: ({ profile } = {}) => profile || 'en',
    scopeFor,
    coreCache: new Map(), overviewCache: new Map(), siteRolesCache: new Map(),
    deviceLocked: () => null,
    refreshLeaseState: async () => {},
    clearDeviceLock: () => {},
    accountLock: run => run(),
    flushLogout: async () => {},
    getMirror: async id => mirror[id],
    setMirror: async (id, value) => { mirror[id] = value; },
    clearQuarantine: async () => {},
    saveLanguagePreference: async () => {},
    persistState: async () => {},
    refreshPending: async () => {},
    resetSavedViews: () => {},
    operationalDay: () => ({ date: '2026-01-02', shift: 'day' }),
    replayOps: async (apiArg, input) => { replays.push({ api: apiArg, ...input }); return { confirmed: 0, failed: 0, pending: 0 }; },
    canReplayOp: () => false,
    registerSync: async () => {},
    toast: () => {},
    errorMessage: error => error.message,
    renderChrome: () => {},
    t: key => messages.en[key] || key,
    esc: value => String(value ?? '').replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]),
    button: (label, command) => `<button data-command="${command}">${messages.en[label] || label}</button>`,
    $: selector => (selector === '#privacy-reack-banner' ? banner : null),
  });
  runInContext(`${uiSource.slice(sessionStart, sessionEnd)}\n${uiSource.slice(loadStart, syncEnd)}\n${uiSource.slice(bannerStart, bannerEnd)}`, context);
  context.render = () => runInContext('renderPrivacyBanner()', context);

  await context.loadData();
  assert.equal(runInContext('session', context).user.id, userId);
  assert.equal(runInContext('privacyNotice', context), null);
  assert.equal(runInContext('privacyNoticePending()', context), true);
  assert.equal(statusReads.length, 0, 'an offline boot cannot read the notice status');
  assert.equal(banner.hidden, false);
  assert.ok(banner.innerHTML.includes(messages.en.privacyReackOffline));
  assert.ok(!banner.innerHTML.includes('id="privacy-reack-form"'));

  // Back online: the online handler clears `offline` and calls syncQueue().
  context.navigator.onLine = true;
  context.offline = false;
  await context.syncQueue();
  assert.equal(statusReads.length, 1, 'reconnection refreshes the notice status before deciding on replay');
  assert.equal(runInContext('privacyNotice', context).version, '2.0-synthetic');
  assert.equal(runInContext('privacyNoticePending()', context), true);
  assert.equal(replays.length, 0, 'replay stays blocked while the gate is pending');
  assert.equal(banner.hidden, false);
  assert.ok(banner.innerHTML.includes('id="privacy-reack-form"'));
  assert.ok(banner.innerHTML.includes('type="checkbox"'));
  assert.ok(banner.innerHTML.includes('2.0-synthetic'));
  assert.ok(!banner.innerHTML.includes(messages.en.privacyReackOffline));

  // After the person acknowledges, the next sync refreshes the status and replays.
  status = { ...status, acknowledged: true };
  await context.syncQueue();
  assert.equal(replays.length, 1);
  assert.equal(runInContext('privacyNoticePending()', context), false);
  assert.equal(banner.hidden, true);
});
