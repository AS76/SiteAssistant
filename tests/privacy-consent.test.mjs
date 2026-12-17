// H3-3c: separate, specific, revocable privacy consent for `new_consent`
// notice changes. The fixture data is synthetic throughout.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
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
import {
  CONSENT_DECISIONS,
  acknowledgePrivacyNotice,
  decidePrivacyConsent,
  noticeConsent,
  noticeStatusForUser,
  privacyReackGate,
} from '../server/privacy-notices.mjs';
import { openSqliteTestDb, openTestDb } from './helpers/db.mjs';
import { authFixture, requestListener } from './helpers/auth.mjs';
import { approvedPrivacyConfig, NOTICE_URL, useNoticeUrl } from './helpers/privacy.mjs';
import { mockIndexedDB, mockLocks } from './helpers/indexeddb.mjs';

const PUBLIC_URL = 'https://invite.example.invalid';
const PASSWORD = 'Synthetic-test-password!';
const VERSION = '3.0-consent';
const PURPOSE = 'synthetic-purpose';

function makeConsentConfig({
  version = VERSION, purpose = PURPOSE, summary, changeSummary, consent,
  state = 'approved', incomplete = false,
} = {}) {
  const base = approvedPrivacyConfig();
  const notice = { ...base.notice, version, state, changeClass: 'new_consent' };
  if (changeSummary !== undefined) notice.changeSummary = changeSummary;
  if (consent !== undefined) notice.consent = consent;
  else notice.consent = { version, purpose, ...(summary === undefined ? {} : { summary }) };
  if (!incomplete) return { ...base, notice };
  return { ...base, notice, operator: { ...base.operator, name: '' } };
}

function makeNoticeConfig({
  changeClass = 'substantial', version = '2.0-synthetic', state = 'approved', incomplete = false,
} = {}) {
  const base = approvedPrivacyConfig();
  const notice = { ...base.notice, version, state, changeClass };
  if (!incomplete) return { ...base, notice };
  return { ...base, notice, operator: { ...base.operator, name: '' } };
}

const expectedStatus = (version, purpose, state, {
  valid = true, summary = '', changeSummary = '',
} = {}) => ({
  version, changeClass: 'new_consent', summary: changeSummary, requiresAck: false, acknowledged: false,
  consent: { version, purpose, summary, state, valid },
});

const consentRows = db => db.all('SELECT * FROM privacy_consent_events ORDER BY recorded_at, id');
const consentEvents = db => db.all(`SELECT * FROM auth_events
  WHERE event IN ('privacy_consent_granted', 'privacy_consent_withdrawn') ORDER BY created_at, id`);
const ackRows = db => db.all('SELECT * FROM privacy_notice_acknowledgements ORDER BY acknowledged_at, id');

const rejectsWith = (promise, status, code) => assert.rejects(promise, error => {
  assert.equal(error.status, status);
  assert.equal(error.code, code);
  return true;
});

async function insertUser(db, suffix = 'consent') {
  const id = randomUUID();
  await db.run(`INSERT INTO users (id, email, name, password_hash, password_algo, created_at)
    VALUES (?, ?, ?, 'synthetic', 'scrypt', ?)`,
  id, `${suffix}-${id}@example.invalid`, 'Synthetic user', '2026-12-01T10:00:00.000Z');
  return { id, language: 'en' };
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

async function httpFixture(t, config = makeConsentConfig()) {
  useNoticeUrl(t, NOTICE_URL);
  const opened = await openTestDb();
  t.after(opened.close);
  const { db } = opened;
  const site = await createSite(db, { code: 'SYN-C', name: 'Synthetic private site consent' });
  const { users, cookies } = await authFixture(db, site);
  const task = await createTask(db, {
    siteId: site.id, title: 'Synthetic private task consent',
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

// ---------------------------------------------------------------------------
// Migration replay and append-only history on both dialects.
for (const driver of ['sqlite', 'pglite']) {
  test(`migration 118 replays and enforces consent history on ${driver === 'sqlite' ? 'SQLite' : 'PGlite'}`, async t => {
    const database = driver === 'sqlite' ? await openSqliteTestDb() : await pgliteDatabase();
    t.after(database.close);
    const { db } = database;
    const dialect = driver === 'sqlite' ? 'sqlite' : 'pg';
    const at = '2026-12-01T10:00:00.000Z';
    assert.equal((await db.all("SELECT version FROM schema_migrations WHERE version = '118'")).length, 1);
    assert.deepEqual(await consentRows(db), []);
    assert.equal(await migrate(db, { driver: dialect, demoSandbox: false }), 0);

    const user = await insertUser(db, 'migration');
    const grantId = randomUUID();
    await db.run(`INSERT INTO privacy_consent_events
      (id, user_id, notice_version, purpose, decision, method, recorded_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)`,
    grantId, user.id, VERSION, PURPOSE, 'grant', 'explicit', at);
    await db.run(`INSERT INTO privacy_consent_events
      (id, user_id, notice_version, purpose, decision, method, recorded_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)`,
    randomUUID(), user.id, VERSION, PURPOSE, 'withdraw', 'explicit', '2026-12-01T10:00:01.000Z');

    // Invalid decision, method, blank identity, overlong purpose and unknown user fail closed.
    for (const [purpose, decision, method, userRow] of [
      [PURPOSE, 'maybe', 'explicit', user.id],
      [PURPOSE, 'grant', 'guessed', user.id],
      ['   ', 'grant', 'explicit', user.id],
      ['x'.repeat(129), 'grant', 'explicit', user.id],
      [PURPOSE, 'grant', 'explicit', randomUUID()],
    ]) {
      await assert.rejects(() => db.run(`INSERT INTO privacy_consent_events
        (id, user_id, notice_version, purpose, decision, method, recorded_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)`,
      randomUUID(), userRow, VERSION, purpose, decision, method, at),
      /check|constraint|foreign/i);
    }
    await assert.rejects(() => db.run(`INSERT INTO privacy_consent_events
      (id, user_id, notice_version, purpose, decision, method, recorded_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)`,
    randomUUID(), user.id, '   ', PURPOSE, 'grant', 'explicit', at), /check|constraint/i);

    const [latest] = await db.all(`SELECT decision FROM privacy_consent_events
      WHERE user_id = ? AND notice_version = ? AND purpose = ?
      ORDER BY recorded_at DESC, id DESC LIMIT 1`, user.id, VERSION, PURPOSE);
    assert.equal(latest.decision, 'withdraw');

    // History is append-only: no rewrite, delete or PostgreSQL truncate.
    await assert.rejects(() => db.run("UPDATE privacy_consent_events SET decision = 'grant' WHERE id = ?", grantId), /append-only/i);
    await assert.rejects(() => db.run('DELETE FROM privacy_consent_events WHERE id = ?', grantId), /append-only/i);
    if (driver === 'pglite') {
      await assert.rejects(() => db.exec('TRUNCATE privacy_consent_events'), /append-only/i);
    }
    assert.equal((await consentRows(db)).length, 2);
  });
}

// ---------------------------------------------------------------------------
// Consent metadata validation.
test('consent metadata is operator-declared, bounded and fails closed when invalid', () => {
  assert.deepEqual(CONSENT_DECISIONS, ['grant', 'withdraw']);
  assert.deepEqual(noticeConsent(makeConsentConfig({ summary: { it: 'Riepilogo sintetico.', en: 'Synthetic summary.' } }), 'it'), {
    valid: true, version: VERSION, purpose: PURPOSE, summary: 'Riepilogo sintetico.',
  });
  assert.deepEqual(noticeConsent(makeConsentConfig({ summary: 'Synthetic plain summary' }), 'en'), {
    valid: true, version: VERSION, purpose: PURPOSE, summary: 'Synthetic plain summary',
  });
  assert.equal(noticeConsent(makeConsentConfig({ summary: 'x'.repeat(1000) })).summary.length, 1000);
  assert.equal(noticeConsent(makeConsentConfig({ summary: 'x'.repeat(1001) })).summary, '');
  // A malformed optional summary is treated as absent, never guessed or truncated.
  for (const summary of [{ it: 'Solo italiano' }, ['not', 'text'], 42, '   ']) {
    const consent = noticeConsent(makeConsentConfig({ summary }));
    assert.equal(consent.valid, true);
    assert.equal(consent.summary, '');
  }
  // Bounded identifiers accept the documented alphabet and trim whitespace.
  assert.equal(noticeConsent({
    notice: { version: ' 1.2.3:scope-A ', consent: { version: ' 1.2.3:scope-A ', purpose: 'purpose_A:1.2' } },
  }).valid, true);
  assert.equal(noticeConsent({
    notice: { version: '1.2.3', consent: { version: '1.2.3', purpose: `a${'b'.repeat(127)}` } },
  }).valid, true);

  const noticeVersion = VERSION;
  for (const consent of [
    null, [], 'synthetic', {},
    { version: VERSION },
    { purpose: PURPOSE },
    { version: '2.0-other', purpose: PURPOSE },
    { version: '   ', purpose: PURPOSE },
    { version: '-bad-version', purpose: PURPOSE },
    { version: 'bad version', purpose: PURPOSE },
    { version: VERSION, purpose: '   ' },
    { version: VERSION, purpose: 'bad purpose' },
    { version: VERSION, purpose: `a${'b'.repeat(128)}` },
    { version: VERSION, purpose: 42 },
  ]) {
    const config = makeConsentConfig({ consent });
    const parsed = noticeConsent(config);
    assert.equal(parsed.valid, false, JSON.stringify(consent));
    assert.equal(parsed.purpose, null, JSON.stringify(consent));
    assert.equal(parsed.summary, '', JSON.stringify(consent));
    assert.equal(typeof parsed.version === 'string' || parsed.version === null, true);
    assert.notEqual(parsed.version, undefined);
  }
  assert.equal(noticeConsent(makeConsentConfig({ consent: null })).version, noticeVersion);
  assert.equal(noticeConsent(makeConsentConfig({ consent: null })).valid, false);
  const missingConfig = makeConsentConfig({ consent: null });
  delete missingConfig.notice.consent;
  assert.equal(noticeConsent(missingConfig).valid, false);
});

// ---------------------------------------------------------------------------
// Helpers on SQLite: state, gate and decision semantics.
test('status, gate and decision helpers grant, withdraw and stay specific to version and purpose', async t => {
  useNoticeUrl(t, NOTICE_URL);
  const opened = await openSqliteTestDb();
  t.after(opened.close);
  const { db } = opened;
  const user = await insertUser(db, 'helper');

  // Invalid/missing metadata fails closed: pending, blocked, unavailable to grant.
  const invalidConfig = makeConsentConfig({ consent: null });
  assert.deepEqual(await noticeStatusForUser(db, invalidConfig, user), expectedStatus(
    VERSION, null, 'pending', { valid: false },
  ));
  assert.equal((await privacyReackGate(db, invalidConfig, user)).code, 'PRIVACY_CONSENT_REQUIRED');
  await rejectsWith(() => decidePrivacyConsent(db, invalidConfig, user, {
    version: VERSION, purpose: PURPOSE, grant: true,
  }), 503, 'PRIVACY_CONSENT_UNAVAILABLE');
  assert.deepEqual(await consentRows(db), []);
  assert.deepEqual(await consentEvents(db), []);

  const config = makeConsentConfig({
    summary: { it: 'Riepilogo sintetico.', en: 'Synthetic summary.' },
    changeSummary: { it: 'Modifica sintetica.', en: 'Synthetic change.' },
  });
  assert.deepEqual(await noticeStatusForUser(db, config, user), expectedStatus(
    VERSION, PURPOSE, 'pending', { summary: 'Synthetic summary.', changeSummary: 'Synthetic change.' },
  ));
  assert.deepEqual(await noticeStatusForUser(db, config, user, { language: 'it' }), expectedStatus(
    VERSION, PURPOSE, 'pending', { summary: 'Riepilogo sintetico.', changeSummary: 'Modifica sintetica.' },
  ));
  assert.deepEqual(await privacyReackGate(db, config, user), {
    status: 409, code: 'PRIVACY_CONSENT_REQUIRED',
    message: 'This privacy change requires separate consent. Acknowledgement of the notice is not sufficient.',
  });
  // Generic acknowledgement remains refused.
  await rejectsWith(() => acknowledgePrivacyNotice(db, config, user, {
    version: VERSION, acknowledge: true,
  }), 409, 'PRIVACY_CONSENT_REQUIRED');
  assert.deepEqual(await ackRows(db), []);
  assert.deepEqual(await consentEvents(db), []);

  // Missing/invalid/stale fields are stable errors and write nothing.
  for (const [input, status, code] of [
    [{}, 400, 'PRIVACY_CONSENT_INVALID'],
    [{ version: 42, purpose: PURPOSE, grant: true }, 400, 'PRIVACY_CONSENT_INVALID'],
    [{ version: '2.0-stale', purpose: PURPOSE, grant: true }, 409, 'PRIVACY_CONSENT_CHANGED'],
    [{ version: VERSION, grant: true }, 400, 'PRIVACY_CONSENT_INVALID'],
    [{ version: VERSION, purpose: 42, grant: true }, 400, 'PRIVACY_CONSENT_INVALID'],
    [{ version: VERSION, purpose: 'other-purpose', grant: true }, 409, 'PRIVACY_CONSENT_CHANGED'],
    [{ version: VERSION, purpose: PURPOSE }, 400, 'PRIVACY_CONSENT_DECISION_REQUIRED'],
    [{ version: VERSION, purpose: PURPOSE, grant: false }, 400, 'PRIVACY_CONSENT_DECISION_REQUIRED'],
    [{ version: VERSION, purpose: PURPOSE, withdraw: false }, 400, 'PRIVACY_CONSENT_DECISION_REQUIRED'],
    [{ version: VERSION, purpose: PURPOSE, grant: 'true' }, 400, 'PRIVACY_CONSENT_DECISION_REQUIRED'],
    [{ version: VERSION, purpose: PURPOSE, withdraw: 1 }, 400, 'PRIVACY_CONSENT_DECISION_REQUIRED'],
    [{ version: VERSION, purpose: PURPOSE, grant: true, withdraw: true }, 400, 'PRIVACY_CONSENT_DECISION_REQUIRED'],
  ]) {
    await rejectsWith(() => decidePrivacyConsent(db, config, user, input), status, code);
  }
  assert.deepEqual(await consentRows(db), []);
  assert.deepEqual(await consentEvents(db), []);

  // Grant allows normal use and records one evidence row plus one bounded event.
  const granted = await decidePrivacyConsent(db, config, user, {
    version: VERSION, purpose: PURPOSE, grant: true,
  }, { ip: '127.0.0.1', userAgent: 'Synthetic browser' });
  assert.deepEqual(granted, expectedStatus(VERSION, PURPOSE, 'granted', {
    summary: 'Synthetic summary.', changeSummary: 'Synthetic change.',
  }));
  assert.equal(await privacyReackGate(db, config, user), null);
  let rows = await consentRows(db);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].user_id, user.id);
  assert.equal(rows[0].notice_version, VERSION);
  assert.equal(rows[0].purpose, PURPOSE);
  assert.equal(rows[0].decision, 'grant');
  assert.equal(rows[0].method, 'explicit');
  assert.ok(Number.isFinite(Date.parse(rows[0].recorded_at)));
  assert.equal(rows.every(row => Object.keys(row).sort().join(',') === 'decision,id,method,notice_version,purpose,recorded_at,user_id'), true);
  let events = await consentEvents(db);
  assert.equal(events.length, 1);
  assert.equal(events[0].event, 'privacy_consent_granted');
  assert.equal(events[0].user_id, user.id);
  assert.equal(events[0].outcome, 'success');
  assert.deepEqual(JSON.parse(events[0].detail_json), {
    notice_url: NOTICE_URL, notice_version: VERSION, purpose: PURPOSE, decision: 'grant', source: 'explicit',
  });

  // Repeating the current decision is an idempotent no-op.
  const repeated = await decidePrivacyConsent(db, config, user, {
    version: VERSION, purpose: PURPOSE, grant: true,
  });
  assert.equal(repeated.consent.state, 'granted');
  assert.equal((await consentRows(db)).length, 1);
  assert.equal((await consentEvents(db)).length, 1);
  // Even after a grant, a generic notice acknowledgement is still refused.
  await rejectsWith(() => acknowledgePrivacyNotice(db, config, user, {
    version: VERSION, acknowledge: true,
  }), 409, 'PRIVACY_CONSENT_REQUIRED');
  assert.deepEqual(await ackRows(db), []);

  // A grant for another purpose does not satisfy this purpose.
  const otherPurposeConfig = makeConsentConfig({ purpose: 'other-purpose' });
  assert.equal((await noticeStatusForUser(db, otherPurposeConfig, user)).consent.state, 'pending');
  assert.equal((await privacyReackGate(db, otherPurposeConfig, user)).code, 'PRIVACY_CONSENT_REQUIRED');
  const otherGranted = await decidePrivacyConsent(db, otherPurposeConfig, user, {
    version: VERSION, purpose: 'other-purpose', grant: true,
  });
  assert.equal(otherGranted.consent.state, 'granted');
  assert.equal(await privacyReackGate(db, otherPurposeConfig, user), null);

  // Withdrawal restores the block for this purpose only.
  const withdrawn = await decidePrivacyConsent(db, config, user, {
    version: VERSION, purpose: PURPOSE, withdraw: true,
  });
  assert.deepEqual(withdrawn, expectedStatus(VERSION, PURPOSE, 'withdrawn', {
    summary: 'Synthetic summary.', changeSummary: 'Synthetic change.',
  }));
  assert.equal((await privacyReackGate(db, config, user)).code, 'PRIVACY_CONSENT_REQUIRED');
  assert.equal(await privacyReackGate(db, otherPurposeConfig, user), null);
  const beforeRepeat = (await consentRows(db)).length;
  const eventsBeforeRepeat = (await consentEvents(db)).length;
  await decidePrivacyConsent(db, config, user, { version: VERSION, purpose: PURPOSE, withdraw: true });
  assert.equal((await consentRows(db)).length, beforeRepeat);
  assert.equal((await consentEvents(db)).length, eventsBeforeRepeat);

  // Re-granting appends history and allows use again.
  await decidePrivacyConsent(db, config, user, { version: VERSION, purpose: PURPOSE, grant: true });
  assert.equal(await privacyReackGate(db, config, user), null);
  rows = (await consentRows(db)).filter(row => row.purpose === PURPOSE);
  assert.deepEqual(rows.map(row => row.decision), ['grant', 'withdraw', 'grant']);
  for (let index = 1; index < rows.length; index++) {
    assert.ok(Date.parse(rows[index].recorded_at) > Date.parse(rows[index - 1].recorded_at));
  }
  events = await consentEvents(db);
  assert.equal(events.length, 4);
  assert.deepEqual(events.map(event => JSON.parse(event.detail_json).decision).sort(), ['grant', 'grant', 'grant', 'withdraw']);

  // A non-new_consent notice refuses the consent endpoint but keeps its own gate.
  const substantial = makeNoticeConfig({ changeClass: 'substantial', version: '2.0-synthetic' });
  await rejectsWith(() => decidePrivacyConsent(db, substantial, user, {
    version: '2.0-synthetic', purpose: PURPOSE, grant: true,
  }), 409, 'PRIVACY_CONSENT_NOT_REQUIRED');
  assert.equal((await privacyReackGate(db, substantial, user)).code, 'PRIVACY_NOTICE_REACK_REQUIRED');
  // Incomplete/inactive notice is unavailable.
  const incomplete = makeConsentConfig({ incomplete: true });
  await rejectsWith(() => decidePrivacyConsent(db, incomplete, user, {
    version: VERSION, purpose: PURPOSE, grant: true,
  }), 503, 'PRIVACY_NOTICE_UNAVAILABLE');
});

test('consent decisions order deterministically on PGlite and keep history append-only', async t => {
  useNoticeUrl(t, NOTICE_URL);
  const database = await pgliteDatabase();
  t.after(database.close);
  const { db } = database;
  const user = await insertUser(db, 'pglite');
  const config = makeConsentConfig();

  // Rapid decisions in the same millisecond must still order by appended decision.
  await decidePrivacyConsent(db, config, user, { version: VERSION, purpose: PURPOSE, grant: true });
  await decidePrivacyConsent(db, config, user, { version: VERSION, purpose: PURPOSE, withdraw: true });
  await decidePrivacyConsent(db, config, user, { version: VERSION, purpose: PURPOSE, grant: true });
  const rows = (await consentRows(db)).filter(row => row.user_id === user.id);
  assert.deepEqual(rows.map(row => row.decision), ['grant', 'withdraw', 'grant']);
  for (let index = 1; index < rows.length; index++) {
    assert.ok(new Date(rows[index].recorded_at).getTime() > new Date(rows[index - 1].recorded_at).getTime());
  }
  assert.equal((await noticeStatusForUser(db, config, user)).consent.state, 'granted');
  assert.equal(await privacyReackGate(db, config, user), null);

  await decidePrivacyConsent(db, config, user, { version: VERSION, purpose: PURPOSE, withdraw: true });
  assert.equal((await noticeStatusForUser(db, config, user)).consent.state, 'withdrawn');
  assert.equal((await privacyReackGate(db, config, user)).code, 'PRIVACY_CONSENT_REQUIRED');
  await rejectsWith(() => acknowledgePrivacyNotice(db, config, user, {
    version: VERSION, acknowledge: true,
  }), 409, 'PRIVACY_CONSENT_REQUIRED');
  assert.deepEqual(await ackRows(db), []);
  assert.equal((await consentRows(db)).length, 4);
  assert.equal((await consentEvents(db)).length, 4);
});

// ---------------------------------------------------------------------------
// HTTP gate, API and security continuity.
test('pending separate consent blocks data APIs for every role while security continuity stays available', async t => {
  const config = makeConsentConfig({
    summary: { it: 'Riepilogo sintetico.', en: 'Synthetic summary.' },
    changeSummary: { it: 'Modifica sintetica.', en: 'Synthetic change.' },
  });
  const f = await httpFixture(t, config);
  const statusShape = expectedStatus(VERSION, PURPOSE, 'pending', {
    summary: 'Synthetic summary.', changeSummary: 'Synthetic change.',
  });
  for (const role of ['owner', 'editor', 'verifier', 'viewer']) {
    const cookie = { cookie: f.cookies[role] };
    const blocked = await f.request('/api/sites', cookie);
    assert.equal(blocked.status, 409, role);
    assert.equal(blocked.body.code, 'PRIVACY_CONSENT_REQUIRED', role);
    assert.deepEqual(Object.keys(blocked.body).sort(), ['code', 'error']);
    const text = JSON.stringify(blocked.body);
    for (const privateValue of ['Synthetic private site consent', 'Synthetic private task consent', f.users[role].email]) {
      assert.equal(text.includes(privateValue), false, `${role} leaked ${privateValue}`);
    }
    const status = await f.request('/api/privacy/notice', cookie);
    assert.equal(status.status, 200, role);
    assert.deepEqual(status.body, statusShape, role);
    const localized = await f.request('/api/privacy/notice?lang=it', cookie);
    assert.deepEqual(localized.body, expectedStatus(VERSION, PURPOSE, 'pending', {
      summary: 'Riepilogo sintetico.', changeSummary: 'Modifica sintetica.',
    }));
  }

  const owner = { cookie: f.cookies.owner };
  const blockedRequests = [
    ['GET', '/api/sites'],
    ['GET', `/api/tasks?site_id=${f.site.id}`],
    ['POST', '/api/tasks', { siteId: f.site.id, title: 'Blocked task', executor: 'Example editor', verifier: 'Example verifier', executor_id: f.users.editor.id, verifier_id: f.users.verifier.id }],
    ['POST', '/api/sites', { code: 'BLOCKED', name: 'Blocked site' }],
    ['GET', `/api/report?site_id=${f.site.id}`],
    ['GET', `/api/dashboard?site_id=${f.site.id}`],
    ['GET', '/api/reporting/overview'],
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
  const countRows = async table => Number((await f.db.get(`SELECT count(*) AS count FROM ${table}`)).count);
  const eventsBefore = await countRows('auth_events');
  const tasksBefore = await countRows('tasks');
  const sitesBefore = await countRows('sites');
  for (const [method, path, body] of blockedRequests) {
    const response = await f.request(path, { ...owner, method, ...(body === undefined ? {} : { body }) });
    assert.equal(response.status, 409, `${method} ${path}`);
    assert.equal(response.body.code, 'PRIVACY_CONSENT_REQUIRED', `${method} ${path}`);
  }
  assert.equal(f.mail.length, 0);
  assert.equal(await countRows('tasks'), tasksBefore);
  assert.equal(await countRows('sites'), sitesBefore);
  assert.equal(await countRows('invitations'), 0);
  assert.equal(await countRows('auth_events'), eventsBefore);
  assert.equal(await countRows('privacy_notice_acknowledgements'), 0);
  assert.equal(await countRows('privacy_consent_events'), 0);

  // The consent endpoint is reachable while pending; a bad request is a 400, not the gate.
  const reachable = await f.request('/api/privacy/consent', { ...owner, method: 'POST', body: {} });
  assert.equal(reachable.status, 400);
  assert.equal(reachable.body.code, 'PRIVACY_CONSENT_INVALID');

  // Login, session identity, preferences, logout, recovery, notices, health and static shell stay open.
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
    const response = await f.request(path, owner);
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

  // Password change still works and the rotated session stays behind the consent gate.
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
  assert.equal((await f.request('/api/sites', { cookie: rotated })).body.code, 'PRIVACY_CONSENT_REQUIRED');
  const newLogin = await f.request('/api/auth/login', { method: 'POST', body: { email: f.users.viewer.email, password: newPassword } });
  assert.equal(newLogin.status, 200);

  // Unauthenticated notice and consent calls are rejected without leaking data.
  assert.equal((await f.request('/api/privacy/notice')).status, 401);
  const unauth = await f.request('/api/privacy/consent', {
    method: 'POST', body: { version: VERSION, purpose: PURPOSE, grant: true },
  });
  assert.equal(unauth.status, 401);
  assert.equal((await f.request('/api/privacy/notice/ack', {
    method: 'POST', body: { version: VERSION, acknowledge: true },
  })).status, 401);
});

test('consent endpoint validates exact version, purpose and decision, is idempotent, revocable and changes no authority or data', async t => {
  const config = makeConsentConfig({
    summary: { it: 'Riepilogo sintetico.', en: 'Synthetic summary.' },
    changeSummary: { it: 'Modifica sintetica.', en: 'Synthetic change.' },
  });
  const f = await httpFixture(t, config);
  const owner = { cookie: f.cookies.owner };
  const membershipsBefore = await f.db.all('SELECT site_id, user_id, role FROM site_members ORDER BY site_id, user_id');
  const siteBefore = await f.db.get('SELECT id, code, name FROM sites WHERE id = ?', f.site.id);
  const taskBefore = await f.db.get('SELECT id, title, status FROM tasks WHERE id = ?', f.task.id);

  for (const [body, expectedStatus, expectedCode] of [
    [{ version: '0.9-stale', purpose: PURPOSE, grant: true }, 409, 'PRIVACY_CONSENT_CHANGED'],
    [{ version: VERSION, purpose: 'other-purpose', grant: true }, 409, 'PRIVACY_CONSENT_CHANGED'],
    [{ grant: true }, 400, 'PRIVACY_CONSENT_INVALID'],
    [{ version: VERSION, grant: true }, 400, 'PRIVACY_CONSENT_INVALID'],
    [{ version: VERSION, purpose: 42, grant: true }, 400, 'PRIVACY_CONSENT_INVALID'],
    [{ version: 42, purpose: PURPOSE, grant: true }, 400, 'PRIVACY_CONSENT_INVALID'],
    [{ version: VERSION, purpose: PURPOSE }, 400, 'PRIVACY_CONSENT_DECISION_REQUIRED'],
    [{ version: VERSION, purpose: PURPOSE, grant: false }, 400, 'PRIVACY_CONSENT_DECISION_REQUIRED'],
    [{ version: VERSION, purpose: PURPOSE, grant: 'true' }, 400, 'PRIVACY_CONSENT_DECISION_REQUIRED'],
    [{ version: VERSION, purpose: PURPOSE, withdraw: 1 }, 400, 'PRIVACY_CONSENT_DECISION_REQUIRED'],
    [{ version: VERSION, purpose: PURPOSE, grant: true, withdraw: true }, 400, 'PRIVACY_CONSENT_DECISION_REQUIRED'],
  ]) {
    const response = await f.request('/api/privacy/consent', { ...owner, method: 'POST', body });
    assert.equal(response.status, expectedStatus, JSON.stringify(body));
    assert.equal(response.body.code, expectedCode, JSON.stringify(body));
  }
  const ack = await f.request('/api/privacy/notice/ack', {
    ...owner, method: 'POST', body: { version: VERSION, acknowledge: true },
  });
  assert.equal(ack.status, 409);
  assert.equal(ack.body.code, 'PRIVACY_CONSENT_REQUIRED');
  assert.equal((await ackRows(f.db)).length, 0);
  assert.deepEqual(await consentRows(f.db), []);
  assert.deepEqual(await consentEvents(f.db), []);
  assert.equal((await f.request('/api/sites', owner)).body.code, 'PRIVACY_CONSENT_REQUIRED');

  const expectedGranted = expectedStatus(VERSION, PURPOSE, 'granted', {
    summary: 'Synthetic summary.', changeSummary: 'Synthetic change.',
  });
  const granted = await f.request('/api/privacy/consent', {
    ...owner, method: 'POST', body: { version: VERSION, purpose: PURPOSE, grant: true },
  });
  assert.equal(granted.status, 200);
  assert.deepEqual(granted.body, expectedGranted);
  assert.equal((await f.request('/api/sites', owner)).status, 200);
  let rows = await consentRows(f.db);
  let events = await consentEvents(f.db);
  assert.equal(rows.length, 1);
  assert.equal(events.length, 1);
  assert.equal(events[0].event, 'privacy_consent_granted');
  assert.deepEqual(JSON.parse(events[0].detail_json), {
    notice_url: NOTICE_URL, notice_version: VERSION, purpose: PURPOSE, decision: 'grant', source: 'explicit',
  });

  // Repeating the current grant is idempotent and changes nothing.
  const repeated = await f.request('/api/privacy/consent', {
    ...owner, method: 'POST', body: { version: VERSION, purpose: PURPOSE, grant: true },
  });
  assert.equal(repeated.status, 200);
  assert.deepEqual(repeated.body, expectedGranted);
  assert.equal((await consentRows(f.db)).length, 1);
  assert.equal((await consentEvents(f.db)).length, 1);

  // A generic notice acknowledgement is still refused even while consent is granted.
  const ackAfterGrant = await f.request('/api/privacy/notice/ack', {
    ...owner, method: 'POST', body: { version: VERSION, acknowledge: true },
  });
  assert.equal(ackAfterGrant.status, 409);
  assert.equal(ackAfterGrant.body.code, 'PRIVACY_CONSENT_REQUIRED');
  assert.equal((await ackRows(f.db)).length, 0);

  // Withdrawal restores the block, is idempotent and can be followed by a new grant.
  const expectedWithdrawn = expectedStatus(VERSION, PURPOSE, 'withdrawn', {
    summary: 'Synthetic summary.', changeSummary: 'Synthetic change.',
  });
  const withdrawn = await f.request('/api/privacy/consent', {
    ...owner, method: 'POST', body: { version: VERSION, purpose: PURPOSE, withdraw: true },
  });
  assert.equal(withdrawn.status, 200);
  assert.deepEqual(withdrawn.body, expectedWithdrawn);
  const blockedAgain = await f.request('/api/sites', owner);
  assert.equal(blockedAgain.status, 409);
  assert.equal(blockedAgain.body.code, 'PRIVACY_CONSENT_REQUIRED');
  const repeatWithdraw = await f.request('/api/privacy/consent', {
    ...owner, method: 'POST', body: { version: VERSION, purpose: PURPOSE, withdraw: true },
  });
  assert.equal(repeatWithdraw.status, 200);
  assert.deepEqual(repeatWithdraw.body, expectedWithdrawn);
  assert.equal((await consentRows(f.db)).length, 2);
  assert.equal((await consentEvents(f.db)).length, 2);
  const regrant = await f.request('/api/privacy/consent', {
    ...owner, method: 'POST', body: { version: VERSION, purpose: PURPOSE, grant: true },
  });
  assert.equal(regrant.status, 200);
  assert.equal(regrant.body.consent.state, 'granted');
  assert.equal((await f.request('/api/sites', owner)).status, 200);

  // Every role can grant consent independently and then use normal APIs.
  for (const role of ['editor', 'verifier', 'viewer']) {
    const cookie = { cookie: f.cookies[role] };
    assert.equal((await f.request('/api/sites', cookie)).body.code, 'PRIVACY_CONSENT_REQUIRED', role);
    const response = await f.request('/api/privacy/consent', {
      ...cookie, method: 'POST', body: { version: VERSION, purpose: PURPOSE, grant: true },
    });
    assert.equal(response.status, 200, role);
    assert.equal(response.body.consent.state, 'granted', role);
    assert.equal((await f.request('/api/sites', cookie)).status, 200, role);
  }
  rows = await consentRows(f.db);
  events = await consentEvents(f.db);
  assert.equal(rows.length, 6);
  assert.equal(events.length, 6);
  for (const row of rows) {
    assert.equal(Object.keys(row).sort().join(',') === 'decision,id,method,notice_version,purpose,recorded_at,user_id', true);
    assert.equal(row.notice_version, VERSION);
    assert.equal(row.purpose, PURPOSE);
    assert.equal(row.method, 'explicit');
    assert.ok(Number.isFinite(Date.parse(row.recorded_at)));
  }
  const ownerRows = rows.filter(row => row.user_id === f.users.owner.id);
  assert.deepEqual(ownerRows.map(row => row.decision), ['grant', 'withdraw', 'grant']);
  for (const event of events) {
    const detail = JSON.parse(event.detail_json);
    assert.deepEqual(Object.keys(detail).sort(), ['decision', 'notice_url', 'notice_version', 'purpose', 'source']);
    assert.equal(detail.notice_url, NOTICE_URL);
    assert.equal(detail.notice_version, VERSION);
    assert.equal(detail.purpose, PURPOSE);
    assert.equal(detail.source, 'explicit');
    assert.ok(['grant', 'withdraw'].includes(detail.decision));
  }
  // No role, membership, site or task changed by consent decisions.
  assert.deepEqual(await f.db.all('SELECT site_id, user_id, role FROM site_members ORDER BY site_id, user_id'), membershipsBefore);
  assert.deepEqual(await f.db.get('SELECT id, code, name FROM sites WHERE id = ?', f.site.id), siteBefore);
  assert.deepEqual(await f.db.get('SELECT id, title, status FROM tasks WHERE id = ?', f.task.id), taskBefore);
});

test('invalid consent metadata, non-new_consent changes and inactive notices fail closed on HTTP', async t => {
  const invalid = await httpFixture(t, makeConsentConfig({ consent: null }));
  const invalidOwner = { cookie: invalid.cookies.owner };
  const invalidStatus = await invalid.request('/api/privacy/notice', invalidOwner);
  assert.equal(invalidStatus.status, 200);
  assert.deepEqual(invalidStatus.body, expectedStatus(VERSION, null, 'pending', { valid: false }));
  assert.equal((await invalid.request('/api/sites', invalidOwner)).body.code, 'PRIVACY_CONSENT_REQUIRED');
  const unavailable = await invalid.request('/api/privacy/consent', {
    ...invalidOwner, method: 'POST', body: { version: VERSION, purpose: PURPOSE, grant: true },
  });
  assert.equal(unavailable.status, 503);
  assert.equal(unavailable.body.code, 'PRIVACY_CONSENT_UNAVAILABLE');
  assert.deepEqual(await consentRows(invalid.db), []);
  assert.deepEqual(await consentEvents(invalid.db), []);

  const malformed = await httpFixture(t, makeConsentConfig({ consent: { version: VERSION, purpose: 'bad purpose' } }));
  const malformedOwner = { cookie: malformed.cookies.owner };
  const malformedStatus = await malformed.request('/api/privacy/notice', malformedOwner);
  assert.equal(malformedStatus.body.consent.valid, false);
  assert.equal(malformedStatus.body.consent.purpose, null);
  const malformedDecision = await malformed.request('/api/privacy/consent', {
    ...malformedOwner, method: 'POST', body: { version: VERSION, purpose: 'bad purpose', grant: true },
  });
  assert.equal(malformedDecision.status, 503);
  assert.equal(malformedDecision.body.code, 'PRIVACY_CONSENT_UNAVAILABLE');
  assert.deepEqual(await consentRows(malformed.db), []);

  const substantial = await httpFixture(t, makeNoticeConfig({
    changeClass: 'substantial', version: '2.0-synthetic',
  }));
  const substantialOwner = { cookie: substantial.cookies.owner };
  const notRequired = await substantial.request('/api/privacy/consent', {
    ...substantialOwner, method: 'POST',
    body: { version: '2.0-synthetic', purpose: PURPOSE, grant: true },
  });
  assert.equal(notRequired.status, 409);
  assert.equal(notRequired.body.code, 'PRIVACY_CONSENT_NOT_REQUIRED');
  assert.deepEqual(await consentRows(substantial.db), []);

  const inactive = await httpFixture(t, makeConsentConfig({ incomplete: true }));
  const inactiveOwner = { cookie: inactive.cookies.owner };
  assert.equal((await inactive.request('/api/sites', inactiveOwner)).status, 200);
  const noticeUnavailable = await inactive.request('/api/privacy/consent', {
    ...inactiveOwner, method: 'POST', body: { version: VERSION, purpose: PURPOSE, grant: true },
  });
  assert.equal(noticeUnavailable.status, 503);
  assert.equal(noticeUnavailable.body.code, 'PRIVACY_NOTICE_UNAVAILABLE');
  assert.deepEqual(await consentRows(inactive.db), []);
});

// ---------------------------------------------------------------------------
// UI, service worker and offline queue.
const uiSource = await readFile(new URL('../app/app.mjs', import.meta.url), 'utf8');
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

test('dedicated consent screen renders purpose, summary, version, state and distinct actions in IT and EN', () => {
  for (const language of ['it', 'en']) {
    const ui = bannerUi(language);
    ui.context.privacyNotice = expectedStatus(VERSION, PURPOSE, 'pending', {
      summary: 'Added <b>consent</b> detail.',
      changeSummary: 'Synthetic change.',
    });
    ui.render();
    const html = ui.banner.innerHTML;
    assert.equal(ui.banner.hidden, false, language);
    assert.match(html, /role="region"/);
    assert.match(html, /aria-labelledby="privacy-consent-title"/);
    assert.match(html, /<h1 id="privacy-consent-title">/);
    assert.ok(html.includes(messages[language].privacyConsentTitle));
    assert.ok(html.includes(messages[language].privacyConsentBody));
    assert.ok(html.includes(messages[language].privacyConsentVersionLabel));
    assert.ok(html.includes(messages[language].privacyConsentPurposeLabel));
    assert.ok(html.includes(messages[language].privacyConsentSummaryLabel));
    assert.ok(html.includes(messages[language].privacyConsentStateLabel));
    assert.ok(html.includes(VERSION));
    assert.ok(html.includes(`<code>${PURPOSE}</code>`));
    assert.ok(html.includes('Added &lt;b&gt;consent&lt;/b&gt; detail.'));
    assert.ok(html.includes(messages[language].privacyConsentState_pending));
    assert.ok(html.includes('id="privacy-consent-form"'));
    assert.ok(html.includes('data-consent-decision="grant"'));
    assert.ok(html.includes('<input type="checkbox" name="consent_grant" aria-required="true">'));
    assert.ok(html.includes(messages[language].privacyConsentGrantCheckbox));
    assert.ok(html.includes(messages[language].privacyConsentGrantSubmit));
    assert.ok(!html.includes(messages[language].privacyReackCheckbox), 'no notice acknowledgement checkbox text');
    assert.ok(!html.includes('name="acknowledge"'), 'no bundled notice acknowledgement input');
    assert.ok(!html.includes('privacy-reack-form'));
    assert.ok(html.includes(`/privacy?lang=${language}`));
    assert.ok(html.includes('data-command="change-password"'));
    assert.ok(html.includes('data-command="logout"'));
    assert.ok(html.includes(messages[language].privacyReackSecurity));

    // Withdrawn state remains blocked and offers a new explicit grant.
    ui.context.privacyNotice = expectedStatus(VERSION, PURPOSE, 'withdrawn');
    ui.render();
    const withdrawnHtml = ui.banner.innerHTML;
    assert.equal(ui.banner.hidden, false, language);
    assert.ok(withdrawnHtml.includes(messages[language].privacyConsentState_withdrawn));
    assert.ok(withdrawnHtml.includes('id="privacy-consent-form"'));
    assert.ok(withdrawnHtml.includes(messages[language].privacyConsentGrantCheckbox));

    // Granted state hides the blocking screen.
    ui.context.privacyNotice = expectedStatus(VERSION, PURPOSE, 'granted');
    ui.render();
    assert.equal(ui.banner.hidden, true, language);
    assert.equal(ui.banner.innerHTML, '');
  }

  // Valid consent offline shows the offline note and disables the grant action.
  const offlineUi = bannerUi('en');
  offlineUi.context.offline = true;
  offlineUi.context.privacyNotice = expectedStatus(VERSION, PURPOSE, 'pending');
  offlineUi.render();
  assert.ok(offlineUi.banner.innerHTML.includes(messages.en.privacyConsentOffline));
  assert.ok(offlineUi.banner.innerHTML.includes('<button type="submit" class="primary" disabled>'));
  assert.ok(offlineUi.banner.innerHTML.includes('id="privacy-consent-form"'));

  // Invalid metadata shows the fail-closed alert with no consent form or checkbox.
  const invalidUi = bannerUi('en');
  invalidUi.context.privacyNotice = expectedStatus(VERSION, null, 'pending', { valid: false });
  invalidUi.render();
  const invalidHtml = invalidUi.banner.innerHTML;
  assert.ok(invalidHtml.includes('role="alert"'));
  assert.ok(invalidHtml.includes(messages.en.privacyConsentUnavailable));
  assert.ok(!invalidHtml.includes('privacy-consent-form'));
  assert.ok(!invalidHtml.includes('type="checkbox"'));
  assert.ok(invalidHtml.includes('/privacy?lang=en'));
  assert.ok(invalidHtml.includes('data-command="change-password"'));
  assert.ok(invalidHtml.includes('data-command="logout"'));

  // Localized consent strings exist in both languages and differ.
  for (const key of [
    'privacyConsentTitle', 'privacyConsentBody', 'privacyConsentVersionLabel', 'privacyConsentPurposeLabel',
    'privacyConsentSummaryLabel', 'privacyConsentStateLabel', 'privacyConsentState_pending',
    'privacyConsentState_granted', 'privacyConsentState_withdrawn', 'privacyConsentGrantCheckbox',
    'privacyConsentGrantCheckboxRequired', 'privacyConsentGrantSubmit', 'privacyConsentWithdraw',
    'privacyConsentDone', 'privacyConsentWithdrawn', 'privacyConsentOffline', 'privacyConsentUnavailable',
    'privacyConsentChanged', 'privacyConsentInvalid', 'privacyConsentDecisionRequired',
    'privacyConsentNotRequired',
  ]) {
    assert.equal(typeof messages.it[key], 'string', `it: ${key}`);
    assert.equal(typeof messages.en[key], 'string', `en: ${key}`);
    assert.ok(messages.it[key].trim().length > 0 && messages.en[key].trim().length > 0, key);
    assert.notEqual(messages.it[key], messages.en[key], key);
  }
  assert.notEqual(messages.it.privacyConsentGrantCheckbox, messages.it.privacyReackCheckbox);
  assert.notEqual(messages.en.privacyConsentGrantCheckbox, messages.en.privacyReackCheckbox);
  assert.notEqual(messages.it.privacyConsentGrantSubmit, messages.it.privacyReackSubmit);
  assert.notEqual(messages.en.privacyConsentGrantSubmit, messages.en.privacyReackSubmit);

  // Error mappings and the Settings withdraw path are wired in the app shell.
  for (const [code, key] of [
    ['PRIVACY_CONSENT_REQUIRED', 'privacyConsentRequired'],
    ['PRIVACY_CONSENT_CHANGED', 'privacyConsentChanged'],
    ['PRIVACY_CONSENT_INVALID', 'privacyConsentInvalid'],
    ['PRIVACY_CONSENT_DECISION_REQUIRED', 'privacyConsentDecisionRequired'],
    ['PRIVACY_CONSENT_UNAVAILABLE', 'privacyConsentUnavailable'],
    ['PRIVACY_CONSENT_NOT_REQUIRED', 'privacyConsentNotRequired'],
  ]) {
    assert.ok(uiSource.includes(`${code}: '${key}'`), `${code} maps to ${key}`);
    assert.equal(typeof messages.it[key], 'string');
    assert.equal(typeof messages.en[key], 'string');
  }
  assert.match(uiSource, /const consentWithdraw = consentNotice\?\.state === 'granted'/);
  assert.ok(uiSource.includes('id="privacy-consent-withdraw-form"'));
  assert.ok(uiSource.includes("t('privacyConsentWithdraw')"));
  assert.ok(uiSource.includes("submitPrivacyConsent(form, 'withdraw')"));
  assert.ok(uiSource.includes("submitPrivacyConsent(form, 'grant')"));
});

test('consent submission requires online, valid metadata and an explicit checkbox, and supports withdrawal', async () => {
  const start = uiSource.indexOf('async function submitPrivacyConsent(form, decision) {');
  const end = uiSource.indexOf("\ndocument.addEventListener('submit'", start);
  assert.ok(start >= 0 && end > start);
  const source = uiSource.slice(start, end);
  const calls = [], errors = [], toasts = [];
  let loaded = 0, closed = 0;
  const pendingStatus = expectedStatus(VERSION, PURPOSE, 'pending', { summary: 'Synthetic summary.' });
  const grantedStatus = expectedStatus(VERSION, PURPOSE, 'granted', { summary: 'Synthetic summary.' });
  const withdrawnStatus = expectedStatus(VERSION, PURPOSE, 'withdrawn', { summary: 'Synthetic summary.' });
  const context = {
    offline: false, navigator: { onLine: true }, language: 'en',
    privacyNotice: pendingStatus,
    storageReady: false, offlineScope: 'scope',
    t: key => messages.en[key] || key,
    formError: (_form, error) => errors.push(messages.en[error.message] || error.message),
    toast: message => toasts.push(message),
    errorMessage: error => error.message,
    api: {
      decidePrivacyConsent: async input => {
        calls.push(input);
        return input.withdraw ? withdrawnStatus : grantedStatus;
      },
    },
    loadData: async () => { loaded++; },
    closeModal: () => { closed++; },
    getMirror: async () => null,
    setMirror: async () => {},
  };
  runInContext(source, createContext(context));
  const makeForm = checked => {
    const submit = { disabled: false, isConnected: true };
    return {
      dataset: {}, isConnected: true, submit,
      querySelector: selector => (selector === 'input[name="consent_grant"]' ? { checked }
        : selector === '[type=submit]' ? submit : null),
    };
  };

  context.offline = true;
  const offlineForm = makeForm(true);
  await context.submitPrivacyConsent(offlineForm, 'grant');
  assert.equal(calls.length, 0);
  assert.equal(errors.at(-1), messages.en.privacyConsentOffline);
  context.offline = false;

  const unchecked = makeForm(false);
  await context.submitPrivacyConsent(unchecked, 'grant');
  assert.equal(calls.length, 0);
  assert.equal(errors.at(-1), messages.en.privacyConsentGrantCheckboxRequired);

  context.privacyNotice = expectedStatus(VERSION, null, 'pending', { valid: false });
  await context.submitPrivacyConsent(makeForm(true), 'grant');
  assert.equal(calls.length, 0);
  assert.equal(errors.at(-1), messages.en.privacyConsentUnavailable);
  context.privacyNotice = pendingStatus;

  await context.submitPrivacyConsent(makeForm(true), 'other');
  assert.equal(calls.length, 0);
  assert.equal(errors.at(-1), messages.en.privacyConsentDecisionRequired);

  const grantForm = makeForm(true);
  await context.submitPrivacyConsent(grantForm, 'grant');
  assert.equal(calls.length, 1);
  assert.deepEqual({ ...calls[0] }, { version: VERSION, purpose: PURPOSE, grant: true });
  assert.equal(loaded, 1);
  assert.equal(context.privacyNotice.consent.state, 'granted');
  assert.equal(toasts.at(-1), messages.en.privacyConsentDone);
  assert.equal(grantForm.submit.disabled, false);
  assert.equal(grantForm.dataset.saving, undefined);
  assert.equal(closed, 0);

  // Withdrawal does not need the grant checkbox and records the explicit withdraw decision.
  const withdrawForm = makeForm(false);
  await context.submitPrivacyConsent(withdrawForm, 'withdraw');
  assert.equal(calls.length, 2);
  assert.deepEqual({ ...calls[1] }, { version: VERSION, purpose: PURPOSE, withdraw: true });
  assert.equal(context.privacyNotice.consent.state, 'withdrawn');
  assert.equal(toasts.at(-1), messages.en.privacyConsentWithdrawn);
  assert.equal(withdrawForm.submit.disabled, false);
  assert.equal(closed, 1);

  // A stale or unavailable consent refreshes the displayed status instead of bypassing the gate.
  for (const code of ['PRIVACY_CONSENT_CHANGED', 'PRIVACY_CONSENT_UNAVAILABLE']) {
    let refreshed = 0;
    context.privacyNotice = pendingStatus;
    context.api.decidePrivacyConsent = async () => {
      throw Object.assign(new Error('stale'), { code });
    };
    context.api.privacyNoticeStatus = async () => {
      refreshed++;
      return expectedStatus('3.1-consent', PURPOSE, 'pending', { summary: 'Updated synthetic summary.' });
    };
    context.render = () => {};
    await context.submitPrivacyConsent(makeForm(true), 'grant');
    assert.equal(refreshed, 1, code);
    assert.equal(context.privacyNotice.version, '3.1-consent', code);
    assert.equal(context.privacyNotice.consent.version, '3.1-consent', code);
    assert.equal(context.privacyNotice.consent.summary, 'Updated synthetic summary.', code);
  }
});

test('service worker and offline queue keep the separate consent gate fail-closed', async () => {
  const version = Number(/const VERSION = 'siteassistant-v15-(\d+)'/.exec(swSource)?.[1]);
  assert.ok(Number.isFinite(version) && version > 115, 'service worker cache version must move past 115');
  const snippet = swSource.slice(swSource.indexOf('const noticePending'), swSource.indexOf('async function runtime'));
  const noticePending = runInNewContext(`${snippet}; noticePending;`);
  assert.equal(noticePending(null), true);
  assert.equal(noticePending({}), true);
  assert.equal(noticePending({ privacyNotice: null }), true);
  assert.equal(noticePending({ privacyNotice: { changeClass: 'editorial', requiresAck: false, acknowledged: false } }), false);
  assert.equal(noticePending({ privacyNotice: { changeClass: 'substantial', requiresAck: true, acknowledged: false } }), true);
  assert.equal(noticePending({ privacyNotice: { changeClass: 'substantial', requiresAck: true, acknowledged: true } }), false);
  const consentNotice = consent => ({ changeClass: 'new_consent', requiresAck: false, acknowledged: false, consent });
  assert.equal(noticePending({ privacyNotice: consentNotice(undefined) }), true);
  assert.equal(noticePending({ privacyNotice: consentNotice({ valid: false, state: 'pending' }) }), true);
  assert.equal(noticePending({ privacyNotice: consentNotice({ valid: true, state: 'pending' }) }), true);
  assert.equal(noticePending({ privacyNotice: consentNotice({ valid: true, state: 'withdrawn' }) }), true);
  assert.equal(noticePending({ privacyNotice: consentNotice({ valid: true, state: 'granted' }) }), false);
  assert.equal(noticePending({ privacyNotice: consentNotice({ valid: false, state: 'granted' }) }), true);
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
      if (calls === 1) throw new ApiError('Separate consent required', { status: 409, code: 'PRIVACY_CONSENT_REQUIRED' });
      return { ...payload, id: 'server-task' };
    },
  };
  const blocked = await store.replayOps(api, { scope, userId });
  assert.deepEqual(blocked, { confirmed: 0, failed: 0, pending: 1 });
  const [pending] = await store.listOps(scope);
  assert.equal(pending.status, 'pending', 'the consent gate keeps the queued operation instead of failing or dropping it');
  assert.equal(pending.error.code, 'PRIVACY_CONSENT_REQUIRED');
  assert.equal(pending.error.status, 409);
  const retried = await store.replayOps(api, { scope, userId });
  assert.deepEqual(retried, { confirmed: 1, failed: 0, pending: 0 });
  assert.equal((await store.listOps(scope)).length, 0);
  assert.equal(calls, 2);
});

test('offline boot shows the consent gate and replays only after the server reports a granted consent', async () => {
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
  let status = expectedStatus(VERSION, PURPOSE, 'pending', { summary: 'Synthetic summary.' });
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
  assert.ok(!banner.innerHTML.includes('id="privacy-consent-form"'));

  // Back online: read the server status first; a pending consent keeps replay blocked.
  context.navigator.onLine = true;
  context.offline = false;
  await context.syncQueue();
  assert.equal(statusReads.length, 1, 'reconnection refreshes the notice status before deciding on replay');
  assert.equal(runInContext('privacyNotice', context).version, VERSION);
  assert.equal(runInContext('privacyNoticePending()', context), true);
  assert.equal(replays.length, 0, 'replay stays blocked while consent is pending');
  assert.equal(banner.hidden, false);
  assert.ok(banner.innerHTML.includes('id="privacy-consent-form"'));
  assert.ok(banner.innerHTML.includes('name="consent_grant"'));
  assert.ok(banner.innerHTML.includes(messages.en.privacyConsentGrantCheckbox));
  assert.ok(banner.innerHTML.includes(VERSION));
  assert.ok(banner.innerHTML.includes(PURPOSE));
  assert.ok(!banner.innerHTML.includes('privacy-reack-form'));

  // Withdrawn consent also keeps the queue blocked.
  status = expectedStatus(VERSION, PURPOSE, 'withdrawn', { summary: 'Synthetic summary.' });
  await context.syncQueue();
  assert.equal(runInContext('privacyNoticePending()', context), true);
  assert.equal(replays.length, 0);
  assert.ok(banner.innerHTML.includes(messages.en.privacyConsentState_withdrawn));

  // Only after the server reports a valid grant does replay proceed.
  status = expectedStatus(VERSION, PURPOSE, 'granted', { summary: 'Synthetic summary.' });
  await context.syncQueue();
  assert.equal(replays.length, 1);
  assert.equal(runInContext('privacyNoticePending()', context), false);
  assert.equal(banner.hidden, true);
});
