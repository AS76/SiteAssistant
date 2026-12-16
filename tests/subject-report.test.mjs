// Read-only data-subject report (H3-4b): counts only, no secrets.
//
// Synthetic fixtures only. Every assertion that touches output checks that no
// personal value, email, name, file name, hash, token or free text escapes:
// the report prints counts, schema names and data-map attributes, nothing else.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { PGlite } from '@electric-sql/pglite';
import { createUser } from '../server/create-user.mjs';
import { createSite } from '../server/repository.mjs';
import { openDb, closeDb } from '../server/db.mjs';
import { migrate } from '../server/migrations/index.mjs';
import { translatePlaceholders } from '../server/storage/pg.mjs';
import { buildSubjectReport, parseSubjectReportArgs } from '../server/subject-report.mjs';
import { isPg, openTestDb } from './helpers/db.mjs';

const password = 'Synthetic-password-123';
const email = 'subject-target@example.invalid';
const name = 'Synthetic Subject';
const now = () => new Date().toISOString();
const daysAgo = days => new Date(Date.now() - days * 86_400_000).toISOString();
const sha = 'a'.repeat(64);
const locator = 'synthetic/object/v1';
const quote = identifier => `"${String(identifier).replaceAll('"', '""')}"`;

const count = async (db, sql, ...values) => Number((await db.get(sql, ...values)).n);

// Every row count per table, dialect-aware: the read-only control snapshot.
async function snapshotAll(db) {
  const tables = isPg
    ? (await db.all(`SELECT table_name AS name FROM information_schema.tables WHERE table_schema = current_schema()`)).map(row => row.name)
    : (await db.all("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")).map(row => row.name);
  const counts = {};
  for (const table of tables.sort()) {
    counts[table] = await count(db, `SELECT COUNT(*) AS n FROM ${quote(table)}`);
  }
  return counts;
}

// Sensitive strings the fixture writes and the report must never repeat.
function forbidden(fixture) {
  return [
    fixture.email, fixture.name, 'Synthetic diary body', 'Synthetic task title',
    'Synthetic executor', 'synthetic.txt', sha, locator, 'hash-secret', '192.0.2.1',
    'Synthetic Person', 'Synthetic Company', 'Synthetic Team', 'Synthetic Course',
    'E-100', 'E-200', 'Synthetic Operator',
  ];
}

const assertOpaque = (output, fixture) => {
  for (const value of forbidden(fixture)) {
    assert.equal(output.includes(value), false, `output leaked ${JSON.stringify(value)}`);
  }
};

async function addAuthEvent(db, userId, createdAt, event = 'login.success') {
  await db.run(`INSERT INTO auth_events (id, user_id, event, outcome, detail_json, created_at)
    VALUES (?, ?, ?, 'success', '{}', ?)`, randomUUID(), userId, event, createdAt);
}

async function addSession(db, userId) {
  await db.run(`INSERT INTO sessions (id, user_id, token_hash, created_at, expires_at)
    VALUES (?, ?, ?, ?, ?)`, randomUUID(), userId, `hash-${randomUUID()}`, now(), daysAgo(-7));
}

async function userFixture(t) {
  const opened = await openTestDb();
  t.after(opened.close);
  const { db } = opened;
  const user = await createUser(db, { email, name, password });
  const other = await createUser(db, { email: 'report-other@example.invalid', name: 'Synthetic Operator', password });
  const site = await createSite(db, { code: 'SR-USER', name: 'Synthetic user site' });
  await addSession(db, user.id);
  await db.run(`INSERT INTO tasks (id, site_id, title, executor, verifier, status, created_at, executor_id)
    VALUES (?, ?, 'Synthetic task title', 'Synthetic executor', 'Synthetic verifier', 'todo', ?, ?)`,
  randomUUID(), site.id, now(), user.id);
  await db.run(`INSERT INTO diary (id, site_id, operational_date, shift, actual, created_at, author_id)
    VALUES (?, ?, '2026-12-16', 'day', 'Synthetic diary body', ?, ?)`,
  randomUUID(), site.id, now(), user.id);
  for (const entityType of ['task', 'diary']) {
    await db.run(`INSERT INTO attachments (id, site_id, entity_type, entity_id, filename, mime, size,
      content_sha256, storage_locator, manifest_version, uploaded_by, created_at)
      VALUES (?, ?, ?, ?, 'synthetic.txt', 'text/plain', 1, ?, ?, 'v1', ?, ?)`,
    randomUUID(), site.id, entityType, randomUUID(), sha, locator, user.id, now());
  }
  await db.run(`INSERT INTO audit_events (id, site_id, entity_type, entity_id, action, at, actor, changes)
    VALUES (?, ?, 'task', ?, 'update', ?, ?, '{}')`, randomUUID(), site.id, randomUUID(), now(), user.id);
  await addAuthEvent(db, user.id, now());
  await addAuthEvent(db, user.id, daysAgo(120));
  await addAuthEvent(db, user.id, daysAgo(121));
  await db.run(`INSERT INTO invitations (id, email, token_hash, created_by, created_at, expires_at, locale, site_role)
    VALUES (?, ?, ?, ?, ?, ?, 'en', NULL)`,
  randomUUID(), 'someone-else@example.invalid', `hash-${randomUUID()}`, user.id, now(), daysAgo(-1));
  await db.run(`INSERT INTO invitations (id, email, token_hash, created_by, created_at, expires_at, locale, site_role)
    VALUES (?, ?, ?, ?, ?, ?, 'en', NULL)`,
  randomUUID(), email, `hash-${randomUUID()}`, other.id, now(), daysAgo(-1));
  await db.run(`INSERT INTO signup_requests (id, email, decision_token_hash, status, requested_at)
    VALUES (?, ?, ?, 'approved', ?)`, randomUUID(), email, `hash-${randomUUID()}`, now());
  return { db, user, site, fixture: { email, name } };
}

const tablesByName = report => Object.fromEntries(report.tables.map(entry => [`${entry.table} ${entry.column}`, entry.count]));

test('user report by email reports exact per-table counts and no secrets', async t => {
  const { db, user } = await userFixture(t);
  const report = await buildSubjectReport(db, { kind: 'user', target: email });
  assert.strictEqual(report.readOnly, true);
  assert.deepStrictEqual(report.subject, { kind: 'user', id: user.id });
  assert.deepStrictEqual(tablesByName(report), {
    'attachments uploaded_by': 2,
    'diary author_id': 1,
    'invitations created_by': 1,
    'invitations email': 1,
    'sessions user_id': 1,
    'signup_requests email': 1,
    'tasks executor_id': 1,
  });
  assert.strictEqual(report.attachments.rows, 2);
  assert.match(report.attachments.note, /locators/i);
  assert.strictEqual(report.audit.actorMatches, 1);
  assert.deepStrictEqual(report.authEvents, {
    total: 3, withinWindow: 1, purgeEligible: 2, windowDays: 90, note: report.authEvents.note,
  });
  assert.ok(report.links === null);
  const attachments = report.tables.find(entry => entry.table === 'attachments');
  assert.deepStrictEqual(attachments.hints, ['restriction']);
  const sessions = report.tables.find(entry => entry.table === 'sessions');
  assert.deepStrictEqual(sessions.hints, ['export', 'erase']);
  assert.equal(JSON.stringify(report).includes(email), false);
  assertOpaque(JSON.stringify(report), { email, name });
});

test('purge-eligible auth events use the retention predicates', async t => {
  const { db, user } = await userFixture(t);
  // Base fixture contributes two eligible rows (120 and 121 days old).
  const pending = randomUUID();
  await db.run(`INSERT INTO auth_events (id, user_id, event, outcome, detail_json, created_at)
    VALUES (?, ?, 'account.erasure_objects_pending', 'success', '{}', ?)`,
  pending, user.id, daysAgo(130));
  const held = randomUUID();
  await db.run(`INSERT INTO auth_events (id, user_id, event, outcome, detail_json, created_at)
    VALUES (?, ?, 'login.success', 'success', '{}', ?)`, held, user.id, daysAgo(130));
  await db.run(`INSERT INTO auth_event_investigations (auth_event_id, investigation_id, opened_at, closed_at)
    VALUES (?, 'INV-OPEN', ?, NULL)`, held, now());
  const released = randomUUID();
  await db.run(`INSERT INTO auth_events (id, user_id, event, outcome, detail_json, created_at)
    VALUES (?, ?, 'login.success', 'success', '{}', ?)`, released, user.id, daysAgo(130));
  await db.run(`INSERT INTO auth_event_investigations (auth_event_id, investigation_id, opened_at, closed_at)
    VALUES (?, 'INV-CLOSED', ?, ?)`, released, daysAgo(131), daysAgo(129));
  const report = await buildSubjectReport(db, { kind: 'user', target: email });
  assert.strictEqual(report.authEvents.total, 6);
  assert.strictEqual(report.authEvents.withinWindow, 1);
  assert.strictEqual(report.authEvents.purgeEligible, 3, 'pending and held rows are not eligible');
  assert.strictEqual(report.authEvents.windowDays, 90);
});

test('the auth-event window follows RETENTION_AUTH_EVENTS_DAYS', async t => {
  const { db, user } = await userFixture(t);
  await addAuthEvent(db, user.id, daysAgo(200));
  const report = await buildSubjectReport(db, { kind: 'user', target: email },
    { env: { RETENTION_AUTH_EVENTS_DAYS: '180' } });
  assert.strictEqual(report.authEvents.windowDays, 180);
  assert.strictEqual(report.authEvents.total, 4);
  assert.strictEqual(report.authEvents.withinWindow, 3, 'the 120-day event is inside a 180-day window');
  assert.strictEqual(report.authEvents.purgeEligible, 1, 'only the 200-day event is eligible');
});

test('user report by user id matches the email report and echoes only the UUID', async t => {
  const { db, user } = await userFixture(t);
  const byId = await buildSubjectReport(db, { kind: 'user', target: user.id });
  const byMail = await buildSubjectReport(db, { kind: 'user', target: email });
  assert.deepStrictEqual(byId.tables, byMail.tables);
  assert.deepStrictEqual(byId.subject, { kind: 'user', id: user.id });
  assertOpaque(JSON.stringify(byId), { email, name });
});

test('an unknown subject fails with a 404 that does not echo the input', async t => {
  const { db } = await userFixture(t);
  await assert.rejects(() => buildSubjectReport(db, { kind: 'user', target: 'missing-person@example.invalid' }), error => {
    assert.strictEqual(error.status, 404);
    assert.strictEqual(error.code, 'SUBJECT_NOT_FOUND');
    assert.equal(error.message.includes('missing-person'), false);
    assert.equal(error.message.includes('@'), false);
    return true;
  });
});

test('the report is read-only: a full per-table snapshot is unchanged after building', async t => {
  const { db, user } = await userFixture(t);
  const before = await snapshotAll(db);
  await buildSubjectReport(db, { kind: 'user', target: email });
  await buildSubjectReport(db, { kind: 'user', target: user.id });
  const after = await snapshotAll(db);
  assert.deepStrictEqual(after, before);
});

test('person report counts direct references and registry account links', async t => {
  const opened = await openTestDb();
  t.after(opened.close);
  const { db } = opened;
  const site = await createSite(db, { code: 'SR-PERSON', name: 'Synthetic person site' });
  const account = await createUser(db, { email: 'person-account@example.invalid', name: 'Synthetic Operator', password });
  const second = await createUser(db, { email: 'person-second@example.invalid', name: 'Synthetic Operator', password });
  const person = randomUUID();
  const at = now();
  await db.run(`INSERT INTO registry_people (id, site_id, name, search_name, created_at, created_by)
    VALUES (?, ?, 'Synthetic Person', 'SYNTHETIC PERSON', ?, ?)`, person, site.id, at, account.id);
  const company = randomUUID();
  await db.run(`INSERT INTO registry_companies (id, site_id, name, search_name, created_at, created_by)
    VALUES (?, ?, 'Synthetic Company', 'SYNTHETIC COMPANY', ?, ?)`, company, site.id, at, account.id);
  const team = randomUUID();
  await db.run(`INSERT INTO registry_teams (id, site_id, name, search_name, created_at, created_by)
    VALUES (?, ?, 'Synthetic Team', 'SYNTHETIC TEAM', ?, ?)`, team, site.id, at, account.id);
  for (const [index, accountId] of [account.id, second.id].entries()) {
    await db.run(`INSERT INTO registry_account_links (id, site_id, person_id, account_id, valid_from, revoked_at, created_at, created_by)
      VALUES (?, ?, ?, ?, '2026-01-01', ?, ?, ?)`,
    randomUUID(), site.id, person, accountId, index === 0 ? '2026-06-01' : null, at, account.id);
  }
  await db.run(`INSERT INTO registry_affiliations (id, site_id, person_id, company_id, relationship, source, valid_from, created_at, created_by)
    VALUES (?, ?, ?, ?, 'employee', 'test', '2026-01-01', ?, ?)`, randomUUID(), site.id, person, company, at, account.id);
  await db.run(`INSERT INTO registry_authority_roles (id, site_id, person_id, role, valid_from, valid_to, created_at, created_by)
    VALUES (?, ?, ?, 'executor', '2026-01-01', '2026-12-31', ?, ?)`, randomUUID(), site.id, person, at, account.id);
  await db.run(`INSERT INTO registry_team_memberships (id, site_id, team_id, person_id, role, valid_from, created_at, created_by)
    VALUES (?, ?, ?, ?, 'member', '2026-01-01', ?, ?)`, randomUUID(), site.id, team, person, at, account.id);
  const before = await snapshotAll(db);
  const report = await buildSubjectReport(db, { kind: 'person', person });
  assert.deepStrictEqual(await snapshotAll(db), before);
  assert.deepStrictEqual(report.subject, { kind: 'person', id: person });
  assert.deepStrictEqual(tablesByName(report), {
    'registry_affiliations site_id+person_id': 1,
    'registry_authority_roles site_id+person_id': 1,
    'registry_team_memberships site_id+person_id': 1,
  });
  assert.deepStrictEqual(report.links, { registryAccountLinks: 2, linkedAccounts: 2 });
  assert.equal(report.attachments, null);
  assert.equal(report.audit, null);
  assert.equal(report.authEvents, null);
  const output = JSON.stringify(report);
  for (const value of ['Synthetic Person', 'SYNTHETIC PERSON', 'Synthetic Company', 'Synthetic Team']) {
    assert.equal(output.includes(value), false, `person report leaked ${value}`);
  }
});

test('person selectors fail closed: unknown person 404, malformed id 400', async t => {
  const { db } = await userFixture(t);
  await assert.rejects(() => buildSubjectReport(db, { kind: 'person', person: randomUUID() }), error => {
    assert.strictEqual(error.status, 404);
    assert.strictEqual(error.code, 'SUBJECT_NOT_FOUND');
    return true;
  });
  await assert.rejects(() => buildSubjectReport(db, { kind: 'person', person: 'not-a-uuid' }), error => {
    assert.strictEqual(error.status, 400);
    assert.strictEqual(error.code, 'INVALID_COMMAND');
    return true;
  });
});

async function employeeFixture(t) {
  const opened = await openTestDb();
  t.after(opened.close);
  const { db } = opened;
  const siteA = await createSite(db, { code: 'SR-SITE-A', name: 'Synthetic site A' });
  const siteB = await createSite(db, { code: 'SR-SITE-B', name: 'Synthetic site B' });
  const operator = await createUser(db, { email: 'workforce-operator@example.invalid', name: 'Synthetic Operator', password });
  const at = now();
  const insertEmployee = (siteId, employeeNo) => {
    const id = randomUUID();
    return db.run(`INSERT INTO employees (id, site_id, employee_no, first_name, last_name, created_at)
      VALUES (?, ?, ?, 'Synthetic', 'Worker', ?)`, id, siteId, employeeNo, at).then(() => id);
  };
  const ambiguousA = await insertEmployee(siteA.id, 'E-100');
  const ambiguousB = await insertEmployee(siteB.id, 'E-100');
  const scoped = await insertEmployee(siteA.id, 'E-200');
  await db.run(`INSERT INTO work_days (id, site_id, employee_id, operational_date, shift, created_at)
    VALUES (?, ?, ?, '2026-12-16', 'day', ?)`, randomUUID(), siteA.id, scoped, at);
  await db.run(`INSERT INTO employee_certifications (id, site_id, employee_id, category, name, created_at, updated_at)
    VALUES (?, ?, ?, 'training', 'Synthetic Course', ?, ?)`, randomUUID(), siteA.id, scoped, at, at);
  await db.run(`INSERT INTO site_members (site_id, user_id, role) VALUES (?, ?, 'owner')`, siteA.id, operator.id);
  await db.run(`INSERT INTO site_member_workforce_links (site_id, member_id, employee_id, created_at, created_by)
    VALUES (?, ?, ?, ?, ?)`, siteA.id, operator.id, scoped, at, operator.id);
  const person = randomUUID();
  await db.run(`INSERT INTO registry_people (id, site_id, name, search_name, created_at, created_by)
    VALUES (?, ?, 'Synthetic Person', 'SYNTHETIC PERSON', ?, ?)`, person, siteA.id, at, operator.id);
  await db.run(`INSERT INTO workforce_person_links (site_id, employee_id, source_namespace, source_employee_no, person_id, fact_date)
    VALUES (?, ?, 'ns', 'E-200', ?, '2026-01-01')`, siteA.id, scoped, person);
  await db.run(`INSERT INTO workforce_company_links (site_id, employee_id, source_namespace, source_employee_no, fact_date)
    VALUES (?, ?, 'ns', 'E-200', '2026-01-01')`, siteA.id, scoped);
  await db.run(`INSERT INTO workforce_team_links (site_id, employee_id, source_namespace, source_employee_no, fact_date)
    VALUES (?, ?, 'ns', 'E-200', '2026-01-01')`, siteA.id, scoped);
  await db.run(`INSERT INTO workforce_source_versions (id, site_id, employee_id, source_namespace, source_employee_no, source_revision, import_kind, observed_at)
    VALUES (?, ?, ?, 'ns', 'E-200', 'r1', 'workbook', ?)`, randomUUID(), siteA.id, scoped, at);
  return { db, siteA, siteB, ambiguousA, ambiguousB, scoped, operator };
}

test('an unscoped employee number matching several sites fails with an opaque 409', async t => {
  const { db, ambiguousA } = await employeeFixture(t);
  await assert.rejects(() => buildSubjectReport(db, { kind: 'employee', employeeNo: 'E-100', site: null }), error => {
    assert.strictEqual(error.status, 409);
    assert.strictEqual(error.code, 'AMBIGUOUS');
    assert.equal(error.message.includes('E-100'), false);
    assert.equal(error.message.includes('Synthetic'), false);
    return true;
  });
  assert.ok(ambiguousA);
});

test('a site-scoped employee number resolves and reports FK children and documented links', async t => {
  const { db, siteA, scoped } = await employeeFixture(t);
  const before = await snapshotAll(db);
  const report = await buildSubjectReport(db, { kind: 'employee', employeeNo: 'E-200', site: siteA.code });
  assert.deepStrictEqual(await snapshotAll(db), before);
  assert.deepStrictEqual(report.subject, {
    kind: 'employee', id: scoped, site: { id: siteA.id, code: 'SR-SITE-A' },
  });
  assert.deepStrictEqual(tablesByName(report), {
    'employee_certifications employee_id': 1,
    'site_member_workforce_links employee_id': 1,
    'work_days employee_id': 1,
    'workforce_company_links employee_id': 1,
    'workforce_person_links employee_id': 1,
    'workforce_source_versions employee_id': 1,
    'workforce_team_links employee_id': 1,
  });
  assert.deepStrictEqual(report.links, { linkedUsers: 1, linkedPersons: 1 });
  const output = JSON.stringify(report);
  assertOpaque(output, { email, name });
  assert.equal(output.includes('E-200'), false, 'the employee number must not be echoed');
  assert.equal(output.includes('Worker'), false);
});

test('the ambiguous employee resolves inside its own site, and unknown scopes fail closed', async t => {
  const { db, siteB, ambiguousA, ambiguousB } = await employeeFixture(t);
  const scoped = await buildSubjectReport(db, { kind: 'employee', employeeNo: 'E-100', site: siteB.id });
  assert.deepStrictEqual(scoped.subject, { kind: 'employee', id: ambiguousB, site: { id: siteB.id, code: 'SR-SITE-B' } });
  const inA = await buildSubjectReport(db, { kind: 'employee', employeeNo: 'E-100', site: 'SR-SITE-A' });
  assert.deepStrictEqual(inA.subject, { kind: 'employee', id: ambiguousA, site: { id: inA.subject.site.id, code: 'SR-SITE-A' } });
  await assert.rejects(() => buildSubjectReport(db, { kind: 'employee', employeeNo: 'E-999', site: 'SR-SITE-A' }),
    error => error.status === 404 && error.code === 'SUBJECT_NOT_FOUND');
  await assert.rejects(() => buildSubjectReport(db, { kind: 'employee', employeeNo: 'E-100', site: 'SR-MISSING' }), error => {
    assert.strictEqual(error.status, 404);
    assert.strictEqual(error.code, 'SITE_NOT_FOUND');
    assert.equal(error.message.includes('SR-MISSING'), false);
    return true;
  });
});

test('argument parsing enforces mutually exclusive selectors and rejects unknown options', () => {
  const personId = randomUUID();
  assert.deepStrictEqual(parseSubjectReportArgs([email, '--json']),
    { kind: 'user', target: email, json: true });
  assert.deepStrictEqual(parseSubjectReportArgs(['--person', personId]),
    { kind: 'person', person: personId, json: false });
  assert.deepStrictEqual(parseSubjectReportArgs(['--employee-no', 'E-1', '--site', 'CODE']),
    { kind: 'employee', employeeNo: 'E-1', site: 'CODE', json: false });
  for (const args of [
    [email, '--person', randomUUID()],
    ['--employee-no', 'E-1', '--person', randomUUID()],
    [email, 'second-target@example.invalid'],
    ['--site', 'CODE'],
    ['--person'],
    ['--employee-no'],
    ['--site', 'CODE', email],
    ['--unknown-flag', email],
    [],
  ]) {
    assert.throws(() => parseSubjectReportArgs(args), { code: 'INVALID_COMMAND' }, `args ${JSON.stringify(args)}`);
  }
  assert.throws(() => parseSubjectReportArgs([]), error => error.message.startsWith('Usage:'));
});

// PGlite exercises the PostgreSQL schema introspection path without a server.
async function pgliteFixture(t) {
  const pg = new PGlite();
  t.after(() => pg.close());
  await pg.exec('CREATE SCHEMA subject_report_test; SET search_path TO subject_report_test;');
  const adapt = connection => ({
    exec: sql => connection.exec(sql),
    get: async (sql, ...params) => (await connection.query(translatePlaceholders(sql), params)).rows[0],
    all: async (sql, ...params) => (await connection.query(translatePlaceholders(sql), params)).rows,
    run: (sql, ...params) => connection.query(translatePlaceholders(sql), params),
  });
  const db = { ...adapt(pg), transaction: fn => pg.transaction(tx => fn(adapt(tx))) };
  await migrate(db, { driver: 'pg' });
  return { db, pg };
}

test('the report runs on the PostgreSQL dialect through PGlite', async t => {
  const { db } = await pgliteFixture(t);
  const userId = randomUUID();
  await db.run(`INSERT INTO users (id, email, name, password_hash, password_algo, created_at)
    VALUES (?, ?, 'Synthetic Subject', 'unused', 'scrypt', ?)`, userId, email, now());
  await db.run(`INSERT INTO sessions (id, user_id, token_hash, created_at, expires_at)
    VALUES (?, ?, ?, ?, ?)`, randomUUID(), userId, `hash-${randomUUID()}`, now(), daysAgo(-1));
  await db.run(`INSERT INTO auth_events (id, user_id, event, outcome, detail_json, created_at)
    VALUES (?, ?, 'login.success', 'success', '{}', ?)`, randomUUID(), userId, now());
  const before = {
    users: await count(db, 'SELECT COUNT(*) AS n FROM users'),
    sessions: await count(db, 'SELECT COUNT(*) AS n FROM sessions'),
    authEvents: await count(db, 'SELECT COUNT(*) AS n FROM auth_events'),
  };
  const report = await buildSubjectReport(db, { kind: 'user', target: email }, { dialect: 'pg' });
  assert.deepStrictEqual(report.subject, { kind: 'user', id: userId });
  assert.deepStrictEqual(tablesByName(report), { 'sessions user_id': 1 });
  assert.strictEqual(report.authEvents.total, 1);
  assert.strictEqual(report.authEvents.withinWindow, 1);
  assert.strictEqual(report.authEvents.purgeEligible, 0);
  assert.deepStrictEqual({
    users: await count(db, 'SELECT COUNT(*) AS n FROM users'),
    sessions: await count(db, 'SELECT COUNT(*) AS n FROM sessions'),
    authEvents: await count(db, 'SELECT COUNT(*) AS n FROM auth_events'),
  }, before);
  assertOpaque(JSON.stringify(report), { email, name });
});

// End-to-end CLI runs against a file database, exactly as an operator would.
const CLI = join(dirname(import.meta.dirname), 'scripts', 'subject-report.mjs');

function cliEnv(dataDir) {
  const env = { ...process.env };
  delete env.DB_DRIVER;
  delete env.DATABASE_URL;
  delete env.DATABASE_URL_TEST;
  env.DATA_DIR = dataDir;
  return env;
}

async function cliFixture() {
  const dir = mkdtempSync(join(tmpdir(), 'subject-report-cli-'));
  const file = join(dir, 'app.db');
  // The CLI under test runs its own process against this file with DATA_DIR:
  // force SQLite here so the fixture stays driver-independent even when the
  // suite runs with DB_DRIVER=pg.
  const db = await openDb(file, { driver: 'sqlite' });
  const user = await createUser(db, { email, name, password });
  const other = await createUser(db, { email: 'cli-other@example.invalid', name: 'Synthetic Operator', password });
  const siteA = await createSite(db, { code: 'CLI-SITE-A', name: 'Synthetic site A' });
  const siteB = await createSite(db, { code: 'CLI-SITE-B', name: 'Synthetic site B' });
  const at = now();
  for (const [siteId, employeeNo] of [[siteA.id, 'E-100'], [siteB.id, 'E-100']]) {
    await db.run(`INSERT INTO employees (id, site_id, employee_no, first_name, last_name, created_at)
      VALUES (?, ?, ?, 'Synthetic', 'Worker', ?)`, randomUUID(), siteId, employeeNo, at);
  }
  await db.run(`INSERT INTO invitations (id, email, token_hash, created_by, created_at, expires_at, locale, site_role)
    VALUES (?, ?, ?, ?, ?, ?, 'en', NULL)`,
  randomUUID(), email, `hash-${randomUUID()}`, other.id, at, daysAgo(-1));
  await closeDb(db);
  return { dir, file, user };
}

function runCli(args, dataDir) {
  return spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', env: cliEnv(dataDir) });
}

test('the CLI prints stable JSON for a user id and never echoes the email or name', async () => {
  const { dir, file, user } = await cliFixture();
  try {
    const result = runCli([user.id, '--json'], file);
    assert.equal(result.status, 0, result.stderr);
    const report = JSON.parse(result.stdout);
    assert.deepStrictEqual(report.subject, { kind: 'user', id: user.id });
    assert.deepStrictEqual(tablesByName(report), { 'invitations email': 1 });
    assertOpaque(result.stdout + result.stderr, { email, name });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the CLI human output stays bounded to counts and schema names', async () => {
  const { dir, file, user } = await cliFixture();
  try {
    const result = runCli([user.id], file);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, new RegExp(`Subject: user ${user.id}`));
    assert.match(result.stdout, /Tables with rows: 1/);
    assert.match(result.stdout, /Note: Read-only counts/);
    assertOpaque(result.stdout + result.stderr, { email, name });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

const scriptSource = readFileSync(new URL('../scripts/subject-report.mjs', import.meta.url), 'utf8');

test('the CLI opens SQLite read-only and PostgreSQL without schema initialization', () => {
  assert.match(scriptSource, /new SqliteStorage\([^;]*readOnly:\s*true/);
  assert.match(scriptSource, /openDb\(undefined,\s*\{\s*driver,\s*migrate:\s*false,\s*initializeSchema:\s*false\s*\}\)/);
});

test('the CLI refuses a missing SQLite database without creating it', () => {
  const dir = mkdtempSync(join(tmpdir(), 'subject-report-missing-'));
  try {
    const missing = join(dir, 'missing', 'app.db');
    const result = runCli([email, '--json'], missing);
    assert.notEqual(result.status, 0);
    assert.equal(result.stdout.trim(), '');
    assert.equal(result.stderr.trim(), 'Subject report failed.');
    assert.equal(existsSync(missing), false);
    assert.equal(existsSync(join(dir, 'missing')), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('CLI errors are fixed and opaque: unknown target and ambiguous employee', async () => {
  const { dir, file } = await cliFixture();
  try {
    const missing = runCli(['missing-person@example.invalid'], file);
    assert.equal(missing.status, 1);
    assert.equal(missing.stderr.trim(), 'Subject not found.');
    assert.equal(missing.stderr.includes('missing-person'), false);
    assert.equal(missing.stdout.trim(), '');
    const ambiguous = runCli(['--employee-no', 'E-100'], file);
    assert.equal(ambiguous.status, 1);
    assert.equal(ambiguous.stderr.trim(), 'The employee number matches more than one site. Re-run with --site.');
    assert.equal(ambiguous.stderr.includes('E-100'), false);
    assert.equal(ambiguous.stdout.trim(), '');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
