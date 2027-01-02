import test from './helpers/exclusion.mjs';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { createServer } from '../server/http.mjs';
import { login, createLoginLimiter, hashPassword } from '../server/auth.mjs';
import { migrate } from '../server/migrations/index.mjs';
import { createSite } from '../server/repository.mjs';
import { computeExceptions, RULE_IDS, RULE_DEFS, RULE_CATALOG, NOT_COVERED } from '../server/exceptions.mjs';
import {
  OWNER_KEYS, TARGET_VIEWS, NOT_COVERED_AREAS, NOT_COVERED_REASONS, NOT_COVERED_PRIORITIES,
} from '../app/exceptions-ui.mjs';
import { apply, plan } from '../server/seed-northline.mjs';
import { translatePlaceholders } from '../server/storage/pg.mjs';
import { authFixture, requestListener } from './helpers/auth.mjs';
import { isPg, openSqliteTestDb, openTestDb } from './helpers/db.mjs';
import { provisionDemoFixture, withDemoEnvironment } from './helpers/demo-seed.mjs';
import { wbsDatabase } from './helpers/wbs.mjs';

async function pgliteDatabase() {
  const pg = new PGlite();
  const adapt = connection => ({
    exec: sql => connection.exec(sql),
    all: async (sql, ...values) => (await connection.query(translatePlaceholders(sql), values)).rows,
    get: async (sql, ...values) => (await connection.query(translatePlaceholders(sql), values)).rows[0],
    run: async (sql, ...values) => ({ rowCount: (await connection.query(translatePlaceholders(sql), values)).affectedRows }),
    isUniqueViolation: error => error.code === '23505',
  });
  const db = { ...adapt(pg), transaction: fn => pg.transaction(tx => fn(adapt(tx))) };
  await migrate(db, { driver: 'pg' });
  return { db, close: () => pg.close() };
}

async function database(t, driver) {
  const fixture = driver === 'sqlite' || isPg
    ? await (driver === 'sqlite' ? openSqliteTestDb : openTestDb)(':memory:')
    : await pgliteDatabase();
  t.after(fixture.close);
  return fixture.db;
}

const TODAY = '2030-03-15';
const NOW = `${TODAY}T12:00:00.000Z`;

for (const driver of ['sqlite', 'pg']) test(`exceptions dashboard ${driver === 'pg' && !isPg ? 'PGlite' : driver}`, async t => {
  const db = await database(t, driver);
  t.mock.timers.enable({ apis: ['Date'], now: new Date(NOW) });
  const auth = await authFixture(db);
  const server = createServer(db);
  t.after(() => server.close());
  const request = requestListener(server);

  const day = offset => {
    const date = new Date(`${TODAY}T00:00:00.000Z`);
    date.setUTCDate(date.getUTCDate() + offset);
    return date.toISOString().slice(0, 10);
  };
  const instant = (daysAgo = 0, time = '10:00:00.000Z') => `${day(-daysAgo)}T${time}`;

  let numbers = 0;
  const nextNumber = () => ++numbers;

  const response = async (query, { cookie = auth.cookies.owner } = {}) => {
    const result = await request(`/api/exceptions${query ? `?${query}` : ''}`, { cookie });
    return result;
  };
  const checked = (result, status = 200) => {
    assert.equal(result.status, status, JSON.stringify(result.body));
    return result.body;
  };

  const addUser = async label => {
    const user = { id: randomUUID(), email: `${label}-${randomUUID().slice(0, 8)}@example.invalid`, name: `Synthetic ${label}` };
    await db.run(`INSERT INTO users (id, email, name, password_hash, password_algo, created_at)
      VALUES (?, ?, ?, ?, 'scrypt', ?)`, user.id, user.email, user.name,
    await hashPassword('Synthetic-test-password!'), new Date().toISOString());
    const result = await login(db, { email: user.email, password: 'Synthetic-test-password!' }, { limiter: createLoginLimiter() });
    return { user, cookie: `sa_session=${result.token}` };
  };

  const newSite = async (label, { members = ['owner'], options = {} } = {}) => {
    const site = await createSite(db, {
      code: `EXC-${randomUUID().slice(0, 8)}`, name: `Synthetic exceptions ${label}`, ...options,
    });
    for (const role of members) {
      await db.run('INSERT INTO site_members (site_id, user_id, role) VALUES (?, ?, ?)',
        site.id, auth.users[role].id, role);
    }
    return site;
  };
  const addMember = async (site, user, role = 'viewer') => {
    await db.run('INSERT INTO site_members (site_id, user_id, role) VALUES (?, ?, ?)', site.id, user.id, role);
  };
  const grant = async (site, user, module) => {
    await db.run(`INSERT INTO member_module_access
      (id, site_id, user_id, module, allowed, created_at, updated_at)
      VALUES (?, ?, ?, ?, TRUE, ?, ?)`, randomUUID(), site.id, user.id, module, instant(0), instant(0));
  };

  const place = async (site, name = 'Synthetic zone') => {
    const id = randomUUID();
    await db.run(`INSERT INTO places (id, site_id, kind, name, created_at, updated_at, created_by)
      VALUES (?, ?, 'zone', ?, ?, ?, ?)`, id, site.id, name, instant(10), instant(10), auth.users.owner.id);
    return id;
  };
  const companyRow = async (site, name = 'Synthetic company') => {
    const id = randomUUID();
    await db.run(`INSERT INTO registry_companies (id, site_id, name, search_name, created_at, created_by)
      VALUES (?, ?, ?, ?, ?, ?)`, id, site.id, name, name.toLowerCase(), instant(10), auth.users.owner.id);
    return { id, name };
  };
  const task = async (site, title = 'Synthetic task') => {
    const id = randomUUID();
    await db.run(`INSERT INTO tasks (id, site_id, title, executor, verifier, status, created_at)
      VALUES (?, ?, ?, 'Synthetic executor', 'Synthetic verifier', 'todo', ?)`,
    id, site.id, title, instant(30));
    return { id, title };
  };
  const dueTask = async (site, {
    title = 'Synthetic due task', status = 'todo', dueDay = null, createdDaysAgo = 30,
  } = {}) => {
    const id = randomUUID();
    await db.run(`INSERT INTO tasks (id, site_id, title, executor, verifier, status, due_date, created_at)
      VALUES (?, ?, ?, 'Synthetic executor', 'Synthetic verifier', ?, ?, ?)`,
    id, site.id, title, status, dueDay, instant(createdDaysAgo));
    return { id, title };
  };
  const taskEvent = async (taskId, { from = 'in_progress', to = 'to_verify', daysAgo = 0 } = {}) => {
    await db.run(`INSERT INTO task_events (task_id, at, actor, from_status, to_status)
      VALUES (?, ?, 'Synthetic actor', ?, ?)`, taskId, instant(daysAgo), from, to);
  };
  const progressItem = async (site, { plannedStart = null, description = 'Synthetic activity' } = {}) => {
    const id = randomUUID();
    const row = await db.get('SELECT COALESCE(MAX(source_row), 0) + 1 AS next FROM site_progress_items WHERE site_id = ?', site.id);
    await db.run(`INSERT INTO site_progress_items
      (id, site_id, description, planned_start, source_row, created_at)
      VALUES (?, ?, ?, ?, ?, ?)`, id, site.id, description, plannedStart, Number(row.next), instant(10));
    return id;
  };
  const itp = async (site, {
    type = 'hold', status = 'planned', progressItemId, placeId = null,
    code = `ITP-${randomUUID().slice(0, 8)}`, title = 'Synthetic ITP point',
    daysAgo = 0, verifiedDaysAgo = null, rejectedDaysAgo = null,
  } = {}) => {
    const id = randomUUID();
    const updatedAt = verifiedDaysAgo !== null ? instant(verifiedDaysAgo)
      : rejectedDaysAgo !== null ? instant(rejectedDaysAgo) : instant(daysAgo);
    await db.run(`INSERT INTO itp_points
      (id, site_id, code, type, title, acceptance_criteria, place_id, site_progress_item_id,
       status, version, created_by, created_at, updated_at, verified_by, verified_at,
       released_by, released_at, rejected_by, rejected_at)
      VALUES (?, ?, ?, ?, ?, 'Synthetic criterion', ?, ?, ?, 1, ?, ?, ?, ?, ?, NULL, NULL, ?, ?)`,
    id, site.id, code, type, title, placeId, progressItemId ?? null, status,
    auth.users.owner.id, instant(daysAgo), updatedAt,
    status === 'verified' ? auth.users.owner.id : null,
    verifiedDaysAgo === null ? null : instant(verifiedDaysAgo),
    status === 'rejected' ? auth.users.owner.id : null,
    rejectedDaysAgo === null ? null : instant(rejectedDaysAgo));
    return { id, code, title };
  };
  const ncr = async (site, {
    daysAgo = 8, severity = 'medium', status = 'issued', title = 'Synthetic NCR',
  } = {}) => {
    const id = randomUUID(), number = nextNumber();
    const display = `NCR-${String(number).padStart(4, '0')}`;
    await db.run(`INSERT INTO quality_ncrs
      (id, site_id, number, display_number, title, description, severity, status,
       responsible_company_name, created_at, created_by, updated_at)
      VALUES (?, ?, ?, ?, ?, 'Synthetic description', ?, ?, 'Synthetic responsible company', ?, ?, ?)`,
    id, site.id, number, display, title, severity, status, instant(daysAgo), auth.users.owner.id, instant(daysAgo));
    return { id, display, title };
  };
  const wir = async (site, placeId, {
    daysAgo = 0, status = 'requested', itpPointId = null, title = 'Synthetic WIR',
  } = {}) => {
    const id = randomUUID(), number = nextNumber();
    const display = `WIR-${String(number).padStart(4, '0')}`;
    await db.run(`INSERT INTO quality_wirs
      (id, site_id, number, display_number, title, description, place_id, itp_point_id,
       requested_by_id, requested_at, status, version, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, 'Synthetic description', ?, ?, ?, ?, ?, 1, ?, ?)`,
    id, site.id, number, display, title, placeId, itpPointId,
    auth.users.owner.id, instant(daysAgo), status, instant(daysAgo), instant(daysAgo));
    return { id, display, title };
  };
  const punch = async (site, placeId, companyId, {
    daysAgo = 0, status = 'open', severity = 'blocking', title = 'Synthetic punch',
  } = {}) => {
    const id = randomUUID();
    const resolved = ['resolved', 'verified', 'closed'].includes(status);
    const verified = ['verified', 'closed'].includes(status);
    await db.run(`INSERT INTO punch_items
      (id, site_id, place_id, title, description, severity, responsible_company_id,
       requested_at, status, version, resolution_note, resolved_by, resolved_at,
       verified_by, verified_at, closed_by, closed_at, rejected_by, rejected_at,
       rejection_note, created_by, created_at, updated_at)
      VALUES (?, ?, ?, ?, 'Synthetic description', ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id, site.id, placeId, title, severity, companyId,
    instant(daysAgo), status,
    resolved ? 'Synthetic resolution' : null,
    resolved ? auth.users.editor.id : null,
    resolved ? instant(daysAgo) : null,
    verified ? auth.users.owner.id : null,
    verified ? instant(daysAgo) : null,
    status === 'closed' ? auth.users.owner.id : null,
    status === 'closed' ? instant(daysAgo) : null,
    status === 'rejected' ? auth.users.owner.id : null,
    status === 'rejected' ? instant(daysAgo) : null,
    status === 'rejected' ? 'Synthetic rejection' : null,
    auth.users.owner.id, instant(daysAgo), instant(daysAgo));
    return { id, title };
  };
  const publishHandover = async (site, kind, refId) => {
    const dossierId = randomUUID(), revisionId = randomUUID();
    await db.run(`INSERT INTO handover_dossiers (id, site_id, title, created_at, updated_at)
      VALUES (?, ?, 'Synthetic dossier', ?, ?)`, dossierId, site.id, instant(10), instant(10));
    await db.run(`INSERT INTO handover_dossier_revisions
      (id, dossier_id, revision, status, title, intended_use, created_at, updated_at)
      VALUES (?, ?, 1, 'published', 'Synthetic dossier', 'Synthetic use', ?, ?)`,
    revisionId, dossierId, instant(10), instant(10));
    await db.run('UPDATE handover_dossiers SET current_revision_id = ? WHERE id = ?', revisionId, dossierId);
    await db.run(`INSERT INTO handover_revision_refs
      (id, revision_id, ref_kind, ref_id, label, ref_status, position, created_at)
      VALUES (?, ?, ?, ?, 'Synthetic area', 'open', 1, ?)`,
    randomUUID(), revisionId, kind, String(refId), instant(10));
    return { dossierId, revisionId };
  };
  const commitment = async (site, taskId, {
    status = 'mancato', promisedDay, reasonCode = null, note = null,
    closedDaysAgo = null, result = 'Synthetic promised result',
  } = {}) => {
    const id = randomUUID();
    const closed = status === 'mancato' || status === 'mantenuto';
    await db.run(`INSERT INTO weekly_commitments
      (id, site_id, task_id, proposed_by_id, responsible_kind, responsible_name,
       result, criterion, promised_day, status, status_reason_code, status_reason_note,
       closed_by_id, closed_at, confirmation_admissible, confirmed_by_id, confirmed_at,
       created_at, updated_at, version)
      VALUES (?, ?, ?, ?, 'crew', 'Synthetic crew', ?, 'Synthetic criterion', ?, ?, ?, ?,
        ?, ?, NULL, NULL, NULL, ?, ?, 1)`,
    id, site.id, taskId, auth.users.owner.id, result, promisedDay, status,
    reasonCode, note,
    closed ? auth.users.owner.id : null,
    closed ? instant(closedDaysAgo ?? 0) : null,
    instant(10), instant(10));
    return { id };
  };
  const employee = async site => {
    const id = randomUUID();
    await db.run(`INSERT INTO employees (id, site_id, employee_no, created_at)
      VALUES (?, ?, ?, ?)`, id, site.id, `EMP-${randomUUID().slice(0, 8)}`, instant(20));
    return id;
  };
  const namedEmployee = async (site, firstName, lastName) => {
    const id = randomUUID();
    await db.run(`INSERT INTO employees (id, site_id, employee_no, first_name, last_name, created_at)
      VALUES (?, ?, ?, ?, ?, ?)`, id, site.id, `EMP-${randomUUID().slice(0, 8)}`,
    firstName, lastName, instant(20));
    return id;
  };
  const certification = async (site, employeeId, {
    name = 'Synthetic qualification', category = 'qualification', expiresOn = null, deletedAt = null,
  } = {}) => {
    const id = randomUUID();
    await db.run(`INSERT INTO employee_certifications
      (id, site_id, employee_id, category, name, issuer, issued_on, expires_on, outcome, notes,
       created_at, updated_at, deleted_at)
      VALUES (?, ?, ?, ?, ?, 'Synthetic issuer', ?, ?, NULL, NULL, ?, ?, ?)`,
    id, site.id, employeeId, category, name, instant(400), expiresOn, instant(20), instant(20), deletedAt);
    return { id, name, expiresOn };
  };
  const deny = async (site, user, module) => {
    await db.run(`INSERT INTO member_module_access
      (id, site_id, user_id, module, allowed, created_at, updated_at)
      VALUES (?, ?, ?, ?, FALSE, ?, ?)`, randomUUID(), site.id, user.id, module, instant(0), instant(0));
  };
  const workDay = async (site, employeeId, operationalDate) => {
    await db.run(`INSERT INTO work_days (id, site_id, employee_id, operational_date, created_at)
      VALUES (?, ?, ?, ?, ?)`, randomUUID(), site.id, employeeId, operationalDate, instant(1));
  };
  const hrSource = async site => {
    await db.run(`INSERT INTO hr_import_sources (site_id, scope_id, run_id, promoted_at)
      VALUES (?, ?, ?, ?)`, site.id, randomUUID(), randomUUID(), instant(1));
  };
  const correspondence = async (site, {
    direction = 'incoming', responseRequired = true, status = 'open', dueDay = null,
    createdDaysAgo = 0, transmittedDaysAgo = null, effectiveDaysAgo = null,
    recordedDaysAgo = null, subject = 'Synthetic correspondence',
  } = {}) => {
    const id = randomUUID(), number = nextNumber();
    const display = `RFI-${String(number).padStart(4, '0')}`;
    await db.run(`INSERT INTO correspondence
      (id, site_id, kind, number, display_number, subject, direction, counterparty,
       status, response_required, due_date, created_at, created_by, updated_at)
      VALUES (?, ?, 'rfi', ?, ?, ?, ?, 'Synthetic counterparty', ?, ${responseRequired ? 'TRUE' : 'FALSE'},
        ?, ?, ?, ?)`,
    id, site.id, String(number), display, subject, direction, status, dueDay,
    instant(createdDaysAgo), auth.users.owner.id, instant(createdDaysAgo));
    if (transmittedDaysAgo !== null) {
      await db.run(`INSERT INTO correspondence_events
        (id, correspondence_id, site_id, event, channel, actor_id, recorded_at, effective_at, note, version)
        VALUES (?, ?, ?, 'transmitted', 'email', ?, ?, ?, NULL, 1)`,
      randomUUID(), id, site.id, auth.users.owner.id,
      instant(recordedDaysAgo ?? transmittedDaysAgo),
      effectiveDaysAgo === null ? null : instant(effectiveDaysAgo));
    }
    return { id, display, subject };
  };

  await t.test('NCR rule honours the default boundary and query overrides', async () => {
    const site = await newSite('ncr');
    const old = await ncr(site, { daysAgo: 8, severity: 'critical', title: 'Old critical' });
    const boundary = await ncr(site, { daysAgo: 7, severity: 'medium', title: 'Seven days' });
    const recent = await ncr(site, { daysAgo: 6, severity: 'critical', title: 'Six days' });
    await ncr(site, { daysAgo: 20, status: 'closed', title: 'Closed' });
    await ncr(site, { daysAgo: 20, status: 'cancelled', title: 'Cancelled' });

    const body = checked(await response(`site_id=${site.id}&rule=ncr_open_overdue`));
    assert.equal(body.rules.length, 1);
    const rule = body.rules[0];
    assert.equal(rule.status, 'ok');
    assert.equal(rule.count, 2);
    assert.deepEqual(rule.threshold, { kind: 'open_overdue', days: 7 });
    assert.deepEqual(rule.items.map(item => item.id), [old.id, boundary.id]);
    assert.deepEqual(rule.items.map(item => item.urgency), ['critical', 'high']);
    assert.deepEqual(rule.items.map(item => item.ageDays), [8, 7]);
    const item = rule.items[0];
    assert.equal(item.reference, old.display);
    assert.equal(item.title, old.title);
    assert.equal(item.status, 'issued');
    assert.equal(item.module, 'quality');
    assert.equal(item.ageKind, 'since_created');
    assert.deepEqual(item.target, { view: 'quality', id: old.id });
    assert.deepEqual(item.expectedOwner, {
      kind: 'company', key: 'responsible_company', name: 'Synthetic responsible company',
    });
    assert.equal(item.siteId, site.id);
    assert.equal(item.siteCode, site.code);
    assert.equal(item.meta.severity, 'critical');
    assert.equal(rule.freshness, NOW);
    assert.equal(body.computedAt, NOW);

    const six = checked(await response(`site_id=${site.id}&rule=ncr_open_overdue&ncr_days=6`));
    assert.equal(six.rules[0].threshold.days, 6);
    assert.equal(six.rules[0].count, 3);
    assert.ok(six.rules[0].items.some(entry => entry.id === recent.id));
    const eight = checked(await response(`site_id=${site.id}&rule=ncr_open_overdue&ncr_days=8`));
    assert.equal(eight.rules[0].count, 1);

    for (const invalid of ['0', '-1', '366', 'abc', '']) {
      const result = await response(`site_id=${site.id}&ncr_days=${invalid}`);
      assert.equal(result.status, 400);
      assert.equal(result.body.code, 'VALIDATION_ERROR');
    }
  });

  await t.test('WIR rule honours default/override and hold-point urgency', async () => {
    const site = await newSite('wir');
    const placeId = await place(site);
    const progressId = await progressItem(site);
    const hold = await itp(site, { status: 'ready', progressItemId: progressId });
    const todayItem = await wir(site, placeId, { daysAgo: 0, title: 'Today' });
    const oneDay = await wir(site, placeId, { daysAgo: 1, title: 'One day' });
    const twoDayHold = await wir(site, placeId, { daysAgo: 2, itpPointId: hold.id, title: 'Hold linked' });
    const threeDay = await wir(site, placeId, { daysAgo: 3, title: 'Three days' });
    await wir(site, placeId, { daysAgo: 10, status: 'passed', title: 'Passed' });

    const body = checked(await response(`site_id=${site.id}&rule=wir_pending_inspection`));
    const rule = body.rules[0];
    assert.equal(rule.status, 'ok');
    assert.equal(rule.count, 4);
    assert.deepEqual(rule.threshold, { kind: 'pending_inspection', days: 0 });
    assert.deepEqual(rule.items.map(item => item.id),
      [threeDay.id, twoDayHold.id, oneDay.id, todayItem.id]);
    assert.deepEqual(rule.items.map(item => item.urgency),
      ['critical', 'critical', 'high', 'attention']);
    assert.equal(rule.items.find(item => item.id === todayItem.id).expectedOwner.key, 'independent_verifier');
    assert.equal(rule.items[0].meta.placeName, 'Synthetic zone');
    assert.deepEqual(rule.items[0].target, { view: 'wirs', id: threeDay.id });

    const one = checked(await response(`site_id=${site.id}&rule=wir_pending_inspection&wir_days=1`));
    assert.equal(one.rules[0].count, 3);
    assert.ok(!one.rules[0].items.some(item => item.id === todayItem.id));
    const three = checked(await response(`site_id=${site.id}&rule=wir_pending_inspection&wir_days=3`));
    assert.equal(three.rules[0].count, 1);
    assert.equal((await response(`site_id=${site.id}&wir_days=366`)).status, 400);
  });

  await t.test('ITP rule includes active holds only and excludes future planned by default', async () => {
    const site = await newSite('itp');
    const placeId = await place(site);
    const nullPlan = await progressItem(site, { plannedStart: null });
    const futurePlan = await progressItem(site, { plannedStart: instant(-1) });
    const pastPlan = await progressItem(site, { plannedStart: instant(3) });

    const plannedNull = await itp(site, { status: 'planned', progressItemId: nullPlan, placeId });
    await itp(site, { status: 'planned', progressItemId: futurePlan, placeId });
    const plannedPast = await itp(site, {
      status: 'planned', progressItemId: pastPlan, placeId, daysAgo: 3,
    });
    const ready = await itp(site, { status: 'ready', progressItemId: nullPlan, placeId, daysAgo: 1 });
    const verified = await itp(site, {
      status: 'verified', progressItemId: nullPlan, placeId, daysAgo: 6, verifiedDaysAgo: 4,
    });
    const rejected = await itp(site, {
      status: 'rejected', progressItemId: nullPlan, placeId, daysAgo: 6, rejectedDaysAgo: 2,
    });
    await itp(site, { status: 'released', progressItemId: nullPlan, placeId });
    await itp(site, { type: 'witness', status: 'ready', placeId });

    const body = checked(await response(`site_id=${site.id}&rule=itp_hold_blocking`));
    const rule = body.rules[0];
    assert.equal(rule.status, 'ok');
    assert.equal(rule.count, 5);
    assert.deepEqual(rule.threshold, { kind: 'active_blocking' });
    assert.deepEqual(rule.items.map(item => item.id),
      [verified.id, plannedPast.id, rejected.id, ready.id, plannedNull.id]);
    assert.deepEqual(rule.items.map(item => item.urgency),
      ['critical', 'critical', 'critical', 'high', 'high']);
    const verifiedItem = rule.items.find(item => item.id === verified.id);
    assert.equal(verifiedItem.status, 'verified');
    assert.equal(verifiedItem.ageDays, 4);
    assert.equal(verifiedItem.ageKind, 'since_verified');
    assert.deepEqual(verifiedItem.expectedOwner, { kind: 'role', key: 'owner_or_release' });
    assert.equal(verifiedItem.meta.progressTitle, 'Synthetic activity');
    const rejectedItem = rule.items.find(item => item.id === rejected.id);
    assert.equal(rejectedItem.expectedOwner.key, 'editor_or_company');
    assert.equal(rule.items.find(item => item.id === plannedNull.id).expectedOwner.key, 'itp_verifier');
    assert.equal(rule.items.find(item => item.id === ready.id).expectedOwner.key, 'itp_verifier');

    const future = checked(await response(
      `site_id=${site.id}&rule=itp_hold_blocking&include_future_planned=true`));
    assert.equal(future.rules[0].count, 6);
    assert.equal((await response(`site_id=${site.id}&include_future_planned=maybe`)).status, 400);
  });

  await t.test('punch rule filters blocking non-terminal items and applies urgency', async () => {
    const site = await newSite('punch');
    const placeId = await place(site);
    const company = await companyRow(site);
    const handoverPlace = await place(site, 'Handover zone');
    const openOld = await punch(site, placeId, company.id, { daysAgo: 5, title: 'Open old' });
    const openThree = await punch(site, placeId, company.id, { daysAgo: 3, title: 'Open three' });
    const handoverItem = await punch(site, handoverPlace, company.id, { daysAgo: 2, title: 'Handover' });
    const resolved = await punch(site, placeId, company.id, { daysAgo: 1, status: 'resolved' });
    const verified = await punch(site, placeId, company.id, { daysAgo: 0, status: 'verified' });
    await punch(site, placeId, company.id, { daysAgo: 10, status: 'closed', title: 'Closed' });
    await punch(site, placeId, company.id, { daysAgo: 10, status: 'rejected', title: 'Rejected' });
    await punch(site, placeId, company.id, { daysAgo: 5, severity: 'major', title: 'Major' });
    await punch(site, placeId, company.id, { daysAgo: 5, severity: 'minor', title: 'Minor' });
    await publishHandover(site, 'place', handoverPlace);

    const body = checked(await response(`site_id=${site.id}&rule=punch_blocking_open`));
    const rule = body.rules[0];
    assert.equal(rule.status, 'ok');
    assert.equal(rule.count, 5);
    assert.deepEqual(rule.threshold, { kind: 'blocking_open', days: 0 });
    assert.deepEqual(rule.items.map(item => item.id),
      [openOld.id, handoverItem.id, openThree.id, resolved.id, verified.id]);
    assert.deepEqual(rule.items.map(item => item.urgency),
      ['critical', 'critical', 'high', 'high', 'high']);
    assert.equal(rule.items.find(item => item.id === handoverItem.id).meta.inPublishedHandover, true);
    assert.equal(rule.items.find(item => item.id === openOld.id).expectedOwner.kind, 'company');
    assert.equal(rule.items.find(item => item.id === resolved.id).expectedOwner.key, 'punch_verifier');
    assert.equal(rule.items.find(item => item.id === verified.id).expectedOwner.key, 'owner_or_editor');
    assert.deepEqual(rule.items.find(item => item.id === openOld.id).target, { view: 'punch', id: openOld.id });

    const two = checked(await response(`site_id=${site.id}&rule=punch_blocking_open&punch_days=2`));
    assert.equal(two.rules[0].count, 3);
    const four = checked(await response(`site_id=${site.id}&rule=punch_blocking_open&punch_days=4`));
    assert.equal(four.rules[0].count, 1);
    assert.equal((await response(`site_id=${site.id}&punch_days=-1`)).status, 400);
  });

  await t.test('punch rule keeps the latest issued handover perimeter while a draft supersedes it', async () => {
    const site = await newSite('punch-superseded');
    const handoverPlace = await place(site, 'Superseded handover zone');
    const company = await companyRow(site);
    const handoverItem = await punch(site, handoverPlace, company.id, {
      daysAgo: 2, title: 'Recent handover punch',
    });
    const { dossierId, revisionId } = await publishHandover(site, 'place', handoverPlace);
    await db.run(`UPDATE handover_dossier_revisions SET status = 'superseded' WHERE id = ?`,
      revisionId);
    await db.run(`INSERT INTO handover_dossier_revisions
      (id, dossier_id, revision, supersedes_id, status, title, intended_use, created_at, updated_at)
      VALUES (?, ?, 2, ?, 'draft', 'Synthetic dossier', 'Synthetic use', ?, ?)`,
    randomUUID(), dossierId, revisionId, instant(1), instant(1));

    const body = checked(await response(`site_id=${site.id}&rule=punch_blocking_open`));
    const item = body.rules[0].items.find(entry => entry.id === handoverItem.id);
    assert.equal(item.meta.inPublishedHandover, true);
    assert.equal(item.urgency, 'critical');
  });

  await t.test('commitments rule reports unavailable without a plan and filters the window', async () => {
    const site = await newSite('commitments');
    const taskRow = await task(site, 'Synthetic commitment task');
    const five = await commitment(site, taskRow.id, {
      promisedDay: day(-5), reasonCode: 'to_determine', note: 'Synthetic pending', closedDaysAgo: 5,
    });
    const otherBlank = await commitment(site, taskRow.id, {
      promisedDay: day(-2), reasonCode: 'other', note: '   ', closedDaysAgo: 2,
    });
    const nullCode = await commitment(site, taskRow.id, {
      promisedDay: day(-1), reasonCode: null, note: 'Synthetic note', closedDaysAgo: 1,
    });
    const ten = await commitment(site, taskRow.id, {
      promisedDay: day(-10), reasonCode: 'to_determine', note: 'Synthetic older', closedDaysAgo: 10,
    });
    await commitment(site, taskRow.id, {
      promisedDay: day(-4), reasonCode: 'materials', note: 'Synthetic material cause', closedDaysAgo: 4,
    });
    await commitment(site, taskRow.id, {
      promisedDay: day(-6), reasonCode: 'other', note: 'Synthetic complete cause', closedDaysAgo: 6,
    });
    await commitment(site, taskRow.id, {
      promisedDay: day(-20), reasonCode: 'to_determine', note: 'Synthetic outside', closedDaysAgo: 20,
    });

    const body = checked(await response(`site_id=${site.id}&rule=commitments_missed_no_reason`));
    const rule = body.rules[0];
    assert.equal(rule.status, 'ok');
    assert.equal(rule.count, 4);
    assert.deepEqual(rule.threshold, { kind: 'missed_no_reason', days: 14 });
    assert.deepEqual(rule.items.map(item => item.id), [ten.id, five.id, otherBlank.id, nullCode.id]);
    assert.deepEqual(rule.items.map(item => item.urgency), ['high', 'high', 'attention', 'attention']);
    const item = rule.items.find(entry => entry.id === five.id);
    assert.deepEqual(item.target, { view: 'tasks', id: taskRow.id });
    assert.equal(item.expectedOwner.key, 'owner_or_verifier');
    assert.equal(item.meta.taskTitle, taskRow.title);
    assert.equal(item.meta.promisedDay, day(-5));
    assert.equal(item.meta.responsibleName, 'Synthetic crew');

    const seven = checked(await response(
      `site_id=${site.id}&rule=commitments_missed_no_reason&commitments_days=7`));
    assert.equal(seven.rules[0].count, 3);
    assert.ok(!seven.rules[0].items.some(entry => entry.id === ten.id));
    assert.equal((await response(`site_id=${site.id}&commitments_days=6`)).status, 400);
    assert.equal((await response(`site_id=${site.id}&commitments_days=91`)).status, 400);

    const emptySite = await newSite('commitments-empty');
    const emptyTask = await task(emptySite, 'Synthetic empty task');
    await commitment(emptySite, emptyTask.id, {
      status: 'proposto', promisedDay: day(-30), reasonCode: null, note: null,
    });
    const missing = checked(await response(`site_id=${emptySite.id}&rule=commitments_missed_no_reason`));
    assert.equal(missing.rules[0].status, 'unavailable');
    assert.equal(missing.rules[0].count, null);
    assert.equal(missing.rules[0].unavailableReason, 'no_commitments_in_window');
    assert.equal(missing.rules[0].freshness, null);
    assert.equal(missing.partialData, true);
    assert.equal(missing.allClear, false);
    assert.equal(missing.summary.total, 0);
  });

  await t.test('attendance rule never reports a false zero and respects grace/timezone', async () => {
    const noSource = await newSite('attendance-empty');
    const missing = checked(await response(
      `site_id=${noSource.id}&rule=attendance_missing_operational_day`));
    assert.equal(missing.rules[0].status, 'unavailable');
    assert.equal(missing.rules[0].count, null);
    assert.equal(missing.rules[0].unavailableReason, 'hr_source_not_configured');
    assert.equal(missing.rules[0].items.length, 0);
    assert.equal(missing.partialData, true);
    assert.equal(missing.allClear, false);

    // Source promoted, previous operational day has presence, cutoff 10:00:
    // at 12:00Z the operational day is open 3 hours, so urgency is attention.
    const site = await newSite('attendance-na', {
      options: { day_cutoff_time: '10:00', time_zone: 'Europe/Rome' },
    });
    const employeeId = await employee(site);
    await hrSource(site);
    await workDay(site, employeeId, day(-1));
    const body = checked(await response(
      `site_id=${site.id}&rule=attendance_missing_operational_day`));
    const rule = body.rules[0];
    assert.equal(rule.status, 'ok');
    assert.equal(rule.count, 1);
    assert.deepEqual(rule.threshold, { kind: 'operational_day', graceMinutes: 0 });
    const item = rule.items[0];
    assert.equal(item.id, site.id);
    assert.equal(item.urgency, 'attention');
    assert.equal(item.ageKind, 'since_operational_day_start');
    assert.equal(item.expectedOwner.key, 'owner_presence_import');
    assert.equal(item.target.view, 'workforce_presence');
    assert.equal(item.meta.operationalDate, TODAY);
    assert.equal(item.meta.previousDayPresent, true);
    assert.equal(item.meta.lastWorkDate, day(-1));
    assert.equal(body.sites[0].operationalDate, TODAY);

    const grace = checked(await response(
      `site_id=${site.id}&rule=attendance_missing_operational_day&attendance_grace_minutes=240`));
    assert.equal(grace.rules[0].status, 'ok');
    assert.equal(grace.rules[0].count, 0);
    assert.equal(grace.rules[0].threshold.graceMinutes, 240);

    await workDay(site, employeeId, TODAY);
    const present = checked(await response(
      `site_id=${site.id}&rule=attendance_missing_operational_day`));
    assert.equal(present.rules[0].status, 'ok');
    assert.equal(present.rules[0].count, 0);

    // Default cutoff 06:00 and no previous-day presence: open >4h => high.
    const defaultSite = await newSite('attendance-default');
    await hrSource(defaultSite);
    const high = checked(await response(
      `site_id=${defaultSite.id}&rule=attendance_missing_operational_day`));
    assert.equal(high.rules[0].count, 1);
    assert.equal(high.rules[0].items[0].urgency, 'high');
    assert.equal((await response(`site_id=${site.id}&attendance_grace_minutes=721`)).status, 400);

    // 12:00Z is 05:00 in Los Angeles during DST, before the 06:00 cutoff:
    // the site operational day is still the previous calendar day.
    const westSite = await newSite('attendance-timezone', {
      options: { day_cutoff_time: '06:00', time_zone: 'America/Los_Angeles' },
    });
    const west = checked(await response(
      `site_id=${westSite.id}&rule=attendance_missing_operational_day`));
    assert.equal(west.sites[0].operationalDate, day(-1));
  });

  await t.test('correspondence rule handles due dates, directions and overdue thresholds', async () => {
    const site = await newSite('correspondence');
    const dueYesterday = await correspondence(site, {
      direction: 'outgoing', dueDay: day(-1), subject: 'Due yesterday', createdDaysAgo: 10,
    });
    const dueSeven = await correspondence(site, {
      dueDay: day(-7), subject: 'Due seven days', createdDaysAgo: 20,
    });
    await correspondence(site, { dueDay: day(0), subject: 'Due today', createdDaysAgo: 10 });
    await correspondence(site, { dueDay: day(3), subject: 'Due future', createdDaysAgo: 10 });
    await correspondence(site, {
      direction: 'incoming', createdDaysAgo: 6, subject: 'Incoming six',
    });
    const incomingSeven = await correspondence(site, {
      direction: 'incoming', createdDaysAgo: 7, subject: 'Incoming seven',
    });
    const incomingFourteen = await correspondence(site, {
      direction: 'incoming', createdDaysAgo: 14, subject: 'Incoming fourteen',
    });
    const outgoingEffective = await correspondence(site, {
      direction: 'outgoing', createdDaysAgo: 20, recordedDaysAgo: 2,
      transmittedDaysAgo: 2, effectiveDaysAgo: 8, subject: 'Outgoing effective',
    });
    await correspondence(site, {
      direction: 'outgoing', createdDaysAgo: 20, subject: 'Outgoing draft',
    });
    await correspondence(site, {
      direction: 'outgoing', createdDaysAgo: 20, transmittedDaysAgo: 6, subject: 'Outgoing six',
    });
    await correspondence(site, {
      responseRequired: false, createdDaysAgo: 30, subject: 'No response required',
    });
    await correspondence(site, {
      status: 'answered', dueDay: day(-30), createdDaysAgo: 40, subject: 'Answered',
    });

    const body = checked(await response(
      `site_id=${site.id}&rule=correspondence_unanswered_overdue`));
    const rule = body.rules[0];
    assert.equal(rule.status, 'ok');
    assert.equal(rule.count, 5);
    assert.deepEqual(rule.threshold, { kind: 'unanswered_overdue', days: 7 });
    assert.deepEqual(rule.items.map(item => item.id),
      [incomingFourteen.id, dueSeven.id, outgoingEffective.id, incomingSeven.id, dueYesterday.id]);
    assert.deepEqual(rule.items.map(item => item.urgency),
      ['critical', 'critical', 'high', 'high', 'high']);
    const dueItem = rule.items.find(item => item.id === dueYesterday.id);
    assert.equal(dueItem.ageKind, 'since_due');
    assert.equal(dueItem.ageDays, 1);
    assert.equal(dueItem.expectedOwner.key, 'counterparty_chase');
    assert.equal(dueItem.expectedOwner.name, 'Synthetic counterparty');
    const incomingItem = rule.items.find(item => item.id === incomingSeven.id);
    assert.equal(incomingItem.ageKind, 'since_created');
    assert.equal(incomingItem.expectedOwner.key, 'internal_team');
    const outgoingItem = rule.items.find(item => item.id === outgoingEffective.id);
    assert.equal(outgoingItem.ageKind, 'since_transmitted');
    assert.equal(outgoingItem.ageDays, 8);
    assert.deepEqual(outgoingItem.target, { view: 'correspondence', id: outgoingEffective.id });

    const ten = checked(await response(
      `site_id=${site.id}&rule=correspondence_unanswered_overdue&correspondence_days=10`));
    assert.equal(ten.rules[0].count, 3);
    assert.deepEqual(ten.rules[0].items.map(item => item.id),
      [incomingFourteen.id, dueSeven.id, dueYesterday.id]);
    assert.deepEqual(ten.rules[0].items.map(item => item.urgency), ['high', 'high', 'high']);
    assert.equal((await response(`site_id=${site.id}&correspondence_days=0`)).status, 400);
    assert.equal((await response(`site_id=${site.id}&correspondence_days=366`)).status, 400);
  });

  await t.test('HSE certification rule warns on expired certificates only and honours the threshold', async () => {
    const site = await newSite('hse-cert');
    const person = await namedEmployee(site, 'Synthetic', 'Operator');
    const older = await certification(site, person, { name: 'MEWP qualification', expiresOn: day(-46) });
    const middle = await certification(site, person, { name: 'Forklift qualification', expiresOn: day(-17) });
    const recent = await certification(site, person, {
      name: 'Work at height training', category: 'training', expiresOn: day(-8),
    });
    const expiringToday = await certification(site, person, { name: 'Expires today', expiresOn: day(0) });
    const future = await certification(site, person, { name: 'Future qualification', expiresOn: day(30) });
    const noExpiry = await certification(site, person, { name: 'No expiry', expiresOn: null });
    const deleted = await certification(site, person, {
      name: 'Deleted expired', expiresOn: day(-60), deletedAt: instant(1),
    });

    const body = checked(await response(`site_id=${site.id}&rule=hse_certification_expired`));
    const rule = body.rules[0];
    assert.equal(rule.status, 'ok');
    assert.equal(rule.module, 'hse');
    assert.equal(rule.count, 3);
    assert.deepEqual(rule.threshold, { kind: 'expired_certification', days: 0 });
    assert.deepEqual(rule.items.map(item => item.id), [older.id, middle.id, recent.id]);
    assert.deepEqual(rule.items.map(item => item.urgency), ['attention', 'attention', 'attention']);
    assert.deepEqual(rule.items.map(item => item.ageDays), [46, 17, 8]);
    assert.deepEqual(rule.items.map(item => item.ageKind),
      ['since_expiry', 'since_expiry', 'since_expiry']);
    const item = rule.items[0];
    assert.equal(item.ruleId, 'hse_certification_expired');
    assert.equal(item.module, 'hse');
    assert.equal(item.reference, 'MEWP qualification · Synthetic Operator');
    assert.equal(item.status, 'expired');
    assert.deepEqual(item.target, { view: 'certifications', id: older.id });
    assert.deepEqual(item.meta, {
      employeeName: 'Synthetic Operator', certificationName: 'MEWP qualification', expiresOn: day(-46),
    });
    // No false positives: valid, future, undated and soft-deleted rows never appear.
    const listed = new Set(rule.items.map(entry => entry.id));
    for (const excluded of [expiringToday, future, noExpiry, deleted]) {
      assert.ok(!listed.has(excluded.id), excluded.name);
    }
    assert.ok(rule.items.every(entry => entry.meta.expiresOn < body.sites[0].operationalDate));

    // The threshold is the number of days beyond expiry: a row is listed when
    // expires_on is strictly before the operational day minus the threshold.
    const seventeen = checked(await response(
      `site_id=${site.id}&rule=hse_certification_expired&hse_certification_days=17`));
    assert.equal(seventeen.rules[0].threshold.days, 17);
    assert.deepEqual(seventeen.rules[0].items.map(entry => entry.id), [older.id]);
    const eight = checked(await response(
      `site_id=${site.id}&rule=hse_certification_expired&hse_certification_days=8`));
    assert.deepEqual(eight.rules[0].items.map(entry => entry.id), [older.id, middle.id]);
    const fifty = checked(await response(
      `site_id=${site.id}&rule=hse_certification_expired&hse_certification_days=50`));
    assert.equal(fifty.rules[0].count, 0);
    for (const invalid of ['-1', '366', 'abc', '']) {
      const result = await response(`site_id=${site.id}&hse_certification_days=${invalid}`);
      assert.equal(result.status, 400, invalid);
      assert.equal(result.body.code, 'VALIDATION_ERROR');
    }

    // Certifications are optional: a site without rows is an honest zero, not unavailable.
    const emptySite = await newSite('hse-cert-empty');
    const empty = checked(await response(`site_id=${emptySite.id}&rule=hse_certification_expired`));
    assert.equal(empty.rules[0].status, 'ok');
    assert.equal(empty.rules[0].count, 0);
    assert.equal(empty.rules[0].unavailableReason, null);
    assert.equal(empty.partialData, false);

    // Lowest rule priority (8): on equal urgency and age another rule is listed first.
    const orderSite = await newSite('hse-cert-priority');
    const orderPerson = await namedEmployee(orderSite, 'Synthetic', 'Operator');
    await certification(orderSite, orderPerson, { name: 'Two days expired', expiresOn: day(-2) });
    const taskRow = await task(orderSite, 'Synthetic priority task');
    const missed = await commitment(orderSite, taskRow.id, {
      promisedDay: day(-2), reasonCode: 'to_determine', note: 'Synthetic pending', closedDaysAgo: 2,
    });
    const capped = checked(await response(`site_id=${orderSite.id}&urgency=attention&limit=1`));
    assert.equal(capped.summary.total, 1);
    assert.deepEqual(capped.rules.flatMap(entry => entry.items).map(entry => entry.id), [missed.id]);
    assert.equal(capped.rules.find(entry => entry.id === 'hse_certification_expired').count, 0);

    // Module gate: without the HSE module the rule is omitted, never zero. The
    // member holds a WRITE_ROLES role and the certifications module, so only the
    // HSE gate decides here.
    const hseUser = await addUser('hse-gate');
    await addMember(site, hseUser.user, 'editor');
    await grant(site, hseUser.user, 'certifications');
    await deny(site, hseUser.user, 'hse');
    const denied = checked(await response(
      `site_id=${site.id}&rule=hse_certification_expired`, { cookie: hseUser.cookie }));
    assert.equal(denied.rules.length, 0);
    assert.equal(denied.summary.evaluatedRules, 0);
    assert.equal(denied.summary.unavailableRules, 0);
    assert.equal(denied.summary.total, 0);
    await db.run('UPDATE member_module_access SET allowed = TRUE WHERE site_id = ? AND user_id = ? AND module = ?',
      site.id, hseUser.user.id, 'hse');
    const allowed = checked(await response(
      `site_id=${site.id}&rule=hse_certification_expired`, { cookie: hseUser.cookie }));
    assert.equal(allowed.rules.length, 1);
    assert.deepEqual(allowed.rules[0].items.map(entry => entry.id), [older.id, middle.id, recent.id]);
  });

  await t.test('HSE certification rule follows the certifications and workforce_names permissions', async () => {
    const site = await newSite('hse-cert-permissions');
    const person = await namedEmployee(site, 'Synthetic', 'Operator');
    const employeeNo = (await db.get('SELECT employee_no FROM employees WHERE id = ?', person)).employee_no;
    const older = await certification(site, person, { name: 'MEWP qualification', expiresOn: day(-46) });
    const recent = await certification(site, person, {
      name: 'Work at height training', category: 'training', expiresOn: day(-8),
    });
    const other = await newSite('hse-cert-permissions-other');
    const otherPerson = await namedEmployee(other, 'Synthetic', 'Operator');
    const otherCert = await certification(other, otherPerson, {
      name: 'Other site qualification', expiresOn: day(-30),
    });
    const scoped = `site_id=${site.id}&rule=hse_certification_expired`;
    const all = 'rule=hse_certification_expired';
    // Nothing of the register may reach a member who cannot read it: not the
    // rows, not their number, and never the identity of the person.
    const absent = (body, secrets) => {
      const dump = JSON.stringify(body);
      for (const secret of secrets) assert.ok(!dump.includes(secret), secret);
    };

    // Viewer with HSE and certifications granted: the role is outside WRITE_ROLES,
    // so listCertifications would refuse the same register.
    const viewer = await addUser('cert-viewer');
    await addMember(site, viewer.user, 'viewer');
    await grant(site, viewer.user, 'hse');
    await grant(site, viewer.user, 'certifications');
    const viewerBody = checked(await response(scoped, { cookie: viewer.cookie }));
    assert.equal(viewerBody.rules.length, 0);
    assert.equal(viewerBody.summary.evaluatedRules, 0);
    assert.equal(viewerBody.summary.unavailableRules, 0);
    assert.equal(viewerBody.summary.total, 0);
    assert.equal(viewerBody.partialData, false);
    absent(viewerBody, [older.id, recent.id, 'MEWP qualification', 'Synthetic Operator', employeeNo]);

    // Verifier with HSE granted and certifications denied: the role is enough,
    // the module is not.
    const denied = await addUser('cert-denied');
    await addMember(site, denied.user, 'verifier');
    await grant(site, denied.user, 'hse');
    await deny(site, denied.user, 'certifications');
    const deniedBody = checked(await response(scoped, { cookie: denied.cookie }));
    assert.equal(deniedBody.rules.length, 0);
    assert.equal(deniedBody.summary.evaluatedRules, 0);
    assert.equal(deniedBody.summary.unavailableRules, 0);
    assert.equal(deniedBody.summary.total, 0);
    absent(deniedBody, [older.id, recent.id, 'MEWP qualification', 'Synthetic Operator', employeeNo]);

    // Editor with certifications but without workforce_names: the expired
    // certificates are listed, the employee name and number are not exposed.
    const member = await addUser('cert-unnamed');
    await addMember(site, member.user, 'editor');
    await grant(site, member.user, 'hse');
    await grant(site, member.user, 'certifications');
    const unnamed = checked(await response(scoped, { cookie: member.cookie }));
    assert.equal(unnamed.rules.length, 1);
    const unnamedRule = unnamed.rules[0];
    assert.equal(unnamedRule.status, 'ok');
    assert.equal(unnamedRule.count, 2);
    assert.deepEqual(unnamedRule.items.map(item => item.id), [older.id, recent.id]);
    assert.deepEqual(unnamedRule.items.map(item => item.urgency), ['attention', 'attention']);
    for (const item of unnamedRule.items) {
      assert.equal(item.reference, item.meta.certificationName);
      assert.deepEqual(Object.keys(item.meta).sort(), ['certificationName', 'expiresOn']);
      assert.ok(!Object.hasOwn(item.meta, 'employeeName'), 'employeeName must not be exposed');
      assert.deepEqual(item.target, { view: 'certifications', id: item.id });
      assert.equal(item.status, 'expired');
    }
    assert.equal(unnamedRule.items[0].reference, 'MEWP qualification');
    assert.equal(unnamedRule.items[0].meta.expiresOn, day(-46));
    assert.equal(unnamedRule.items[0].ageDays, 46);
    absent(unnamed, ['Synthetic Operator', 'Operator', employeeNo, otherCert.id]);

    // Per-site omission: on the second site the same member is only a viewer, so
    // that site contributes nothing while the first one keeps its items.
    await addMember(other, member.user, 'viewer');
    const perSite = checked(await response(all, { cookie: member.cookie }));
    assert.equal(perSite.scope.accessibleSiteCount, 2);
    assert.equal(perSite.rules.length, 1);
    assert.equal(perSite.rules[0].status, 'ok');
    assert.equal(perSite.rules[0].count, 2);
    assert.deepEqual(perSite.rules[0].items.map(item => item.id), [older.id, recent.id]);
    assert.ok(perSite.rules[0].items.every(item => item.siteId === site.id));
    absent(perSite, [otherCert.id, 'Other site qualification']);

    // With workforce_names the item is the one the owner sees: name in the
    // reference and in the meta, nothing else changes.
    await grant(site, member.user, 'workforce_names');
    const named = checked(await response(scoped, { cookie: member.cookie }));
    assert.equal(named.rules.length, 1);
    const namedRule = named.rules[0];
    assert.equal(namedRule.status, 'ok');
    assert.deepEqual(namedRule.items.map(item => item.id), [older.id, recent.id]);
    assert.equal(namedRule.items[0].reference, 'MEWP qualification · Synthetic Operator');
    assert.deepEqual(namedRule.items[0].meta, {
      employeeName: 'Synthetic Operator', certificationName: 'MEWP qualification', expiresOn: day(-46),
    });
    assert.equal(namedRule.items[1].reference, 'Work at height training · Synthetic Operator');
    assert.deepEqual(namedRule.items[1].meta, {
      employeeName: 'Synthetic Operator', certificationName: 'Work at height training', expiresOn: day(-8),
    });
  });

  await t.test('ordering is deterministic by urgency, age, rule priority and limit caps items', async () => {
    const site = await newSite('ordering');
    const placeId = await place(site);
    const company = await companyRow(site);
    const taskRow = await task(site, 'Synthetic ordering task');
    const progressId = await progressItem(site, { plannedStart: instant(4) });

    const criticalNcr = await ncr(site, { daysAgo: 8, severity: 'critical', title: 'Critical NCR' });
    const highNcr = await ncr(site, { daysAgo: 10, severity: 'low', title: 'High NCR' });
    const attentionWir = await wir(site, placeId, { daysAgo: 0, title: 'Attention WIR' });
    const highWir = await wir(site, placeId, { daysAgo: 1, title: 'High WIR' });
    const criticalPunch = await punch(site, placeId, company.id, { daysAgo: 5, title: 'Critical punch' });
    const verifiedItp = await itp(site, {
      status: 'verified', progressItemId: progressId, placeId, daysAgo: 6, verifiedDaysAgo: 4,
    });
    const attentionCommitment = await commitment(site, taskRow.id, {
      promisedDay: day(-2), reasonCode: 'to_determine', note: 'Synthetic pending', closedDaysAgo: 2,
    });
    const highCorrespondence = await correspondence(site, {
      dueDay: day(-1), subject: 'High correspondence', createdDaysAgo: 10,
    });

    // Expected order: critical by age desc, then high by age desc (WIR before
    // correspondence on the same age because rule priority), then attention.
    const expected = [
      criticalNcr.id, criticalPunch.id, verifiedItp.id,
      highNcr.id, highWir.id, highCorrespondence.id,
      attentionCommitment.id, attentionWir.id,
    ];
    const body = checked(await response(`site_id=${site.id}`));
    const flat = body.rules.flatMap(rule => rule.items).map(item => item.id);
    // Rules are returned in contract order, not global order; build the global
    // order from the per-rule lists by re-sorting the same items.
    const urgencyRank = { critical: 3, high: 2, attention: 1 };
    const rulePriority = {
      itp_hold_blocking: 1, punch_blocking_open: 2, wir_pending_inspection: 3,
      ncr_open_overdue: 4, correspondence_unanswered_overdue: 5,
      attendance_missing_operational_day: 6, commitments_missed_no_reason: 7,
    };
    const items = body.rules.flatMap(rule => rule.items);
    items.sort((left, right) =>
      urgencyRank[right.urgency] - urgencyRank[left.urgency]
      || right.ageDays - left.ageDays
      || rulePriority[left.ruleId] - rulePriority[right.ruleId]
      || String(left.siteCode).localeCompare(String(right.siteCode))
      || String(left.id).localeCompare(String(right.id)));
    assert.deepEqual(items.map(item => item.id), expected);
    assert.ok(flat.length >= expected.length);
    assert.equal(body.summary.total, 8);
    assert.deepEqual(body.summary.byUrgency, { critical: 3, high: 3, attention: 2 });
    assert.equal(body.partialData, true); // attendance has no configured source
    assert.equal(body.allClear, false);

    const limited = checked(await response(`site_id=${site.id}&limit=3`));
    assert.equal(limited.summary.total, 3);
    assert.deepEqual(limited.summary.byUrgency, { critical: 3, high: 0, attention: 0 });
    const limitedItems = limited.rules.flatMap(rule => rule.items);
    assert.deepEqual(limitedItems.map(item => item.id).sort(), expected.slice(0, 3).sort());
    assert.equal(limited.summary.unavailableRules, 1);

    const attention = checked(await response(`site_id=${site.id}&urgency=attention&rule=commitments_missed_no_reason`));
    assert.equal(attention.rules[0].count, 1);
    assert.equal(attention.rules[0].items[0].id, attentionCommitment.id);
    for (const invalid of ['limit=0', 'limit=501', 'limit=abc', 'urgency=urgent', 'rule=unknown', 'bogus=1']) {
      const result = await response(`site_id=${site.id}&${invalid}`);
      assert.equal(result.status, 400, invalid);
      assert.equal(result.body.code, 'VALIDATION_ERROR');
    }
  });

  await t.test('site access, module gates and isolation never leak another site', async () => {
    const siteA = await newSite('access-a');
    const siteB = await newSite('access-b');
    const itemA = await ncr(siteA, { daysAgo: 9, title: 'Site A NCR' });
    const itemB = await ncr(siteB, { daysAgo: 9, title: 'Site B NCR' });

    const userA = await addUser('site-a-only');
    await addMember(siteA, userA.user, 'viewer');
    await grant(siteA, userA.user, 'quality');

    const scopedAll = checked(await response(`rule=ncr_open_overdue`, { cookie: userA.cookie }));
    assert.equal(scopedAll.scope.siteId, null);
    assert.equal(scopedAll.scope.accessibleSiteCount, 1);
    assert.equal(scopedAll.rules[0].count, 1);
    assert.equal(scopedAll.rules[0].items[0].id, itemA.id);
    assert.equal(scopedAll.sites.length, 1);
    assert.equal(scopedAll.sites[0].id, siteA.id);

    const inaccessible = await response(`site_id=${siteB.id}`, { cookie: userA.cookie });
    assert.equal(inaccessible.status, 404);
    assert.equal(inaccessible.body.code, 'SITE_NOT_FOUND');
    const missing = await response(`site_id=${randomUUID()}`, { cookie: userA.cookie });
    assert.equal(missing.status, 404);
    assert.equal(missing.body.code, 'SITE_NOT_FOUND');
    const malformed = await response('site_id=not-a-uuid', { cookie: userA.cookie });
    assert.equal(malformed.status, 400);
    assert.equal(malformed.body.code, 'VALIDATION_ERROR');

    const unauthenticated = await request('/api/exceptions');
    assert.equal(unauthenticated.status, 401);

    // Module gate per site: quality allowed on A, denied on B.
    const moduleUser = await addUser('module-gate');
    await addMember(siteA, moduleUser.user, 'viewer');
    await addMember(siteB, moduleUser.user, 'viewer');
    await grant(siteA, moduleUser.user, 'quality');
    const gated = checked(await response('rule=ncr_open_overdue', { cookie: moduleUser.cookie }));
    assert.equal(gated.rules.length, 1);
    assert.equal(gated.rules[0].count, 1);
    assert.deepEqual(gated.rules[0].items.map(item => item.id), [itemA.id]);
    assert.ok(!JSON.stringify(gated).includes(itemB.id));
    const deniedSite = checked(await response(
      `site_id=${siteB.id}&rule=ncr_open_overdue`, { cookie: moduleUser.cookie }));
    assert.equal(deniedSite.rules.length, 0);
    assert.equal(deniedSite.summary.evaluatedRules, 0);
    assert.equal(deniedSite.summary.unavailableRules, 0);
    assert.equal(deniedSite.partialData, false);
    assert.equal(deniedSite.allClear, false);
    assert.equal(deniedSite.summary.total, 0);

    // Requesting one site does not include the other site's record.
    const onlyA = checked(await response(`site_id=${siteA.id}&rule=ncr_open_overdue`));
    assert.equal(onlyA.scope.siteId, siteA.id);
    assert.equal(onlyA.scope.accessibleSiteCount, 1);
    assert.equal(onlyA.summary.total, 1);
    assert.ok(!JSON.stringify(onlyA).includes(itemB.id));
  });

  await t.test('allClear is honest: module-omitted rules can be clear, unavailable never is', async () => {
    const minimalUser = await addUser('minimal');
    const site = await newSite('allclear');
    await addMember(site, minimalUser.user, 'viewer'); // standard preset: tasks, no strict modules
    const taskRow = await task(site, 'Synthetic clear task');
    await commitment(site, taskRow.id, {
      status: 'proposto', promisedDay: day(-1), reasonCode: null, note: null,
    });
    const clear = checked(await response('', { cookie: minimalUser.cookie }));
    // The standard preset grants HSE to a viewer, but a viewer is outside the
    // WRITE_ROLES perimeter of the certification register: the rule is omitted,
    // and a rule the member may not read can never make the state unclear.
    // The two task rules share the tasks module with the commitments rule.
    assert.deepEqual(clear.rules.map(rule => rule.id),
      ['commitments_missed_no_reason', 'task_overdue', 'verification_stalled']);
    assert.equal(clear.rules[0].status, 'ok');
    assert.equal(clear.rules[0].count, 0);
    assert.deepEqual(clear.rules.map(rule => rule.count), [0, 0, 0]);
    assert.equal(clear.summary.total, 0);
    assert.equal(clear.summary.evaluatedRules, 3);
    assert.equal(clear.summary.unavailableRules, 0);
    assert.equal(clear.partialData, false);
    assert.equal(clear.allClear, true);
    // allClear is about the active rules only: the declared coverage says the
    // perimeter is not complete, and a client must not read it as "all clear".
    assert.equal(clear.coverage.complete, false);
    assert.equal(clear.coverage.notCovered.length, 3);

    // The same site seen by a certification reader: the omitted rule comes back
    // and reports an honest zero on a site without certificates.
    const readerUser = await addUser('allclear-reader');
    await addMember(site, readerUser.user, 'editor');
    const reader = checked(await response('', { cookie: readerUser.cookie }));
    assert.deepEqual(reader.rules.map(rule => rule.id),
      ['commitments_missed_no_reason', 'hse_certification_expired', 'task_overdue', 'verification_stalled']);
    assert.equal(reader.rules[0].status, 'ok');
    assert.equal(reader.rules[0].count, 0);
    assert.equal(reader.rules[1].status, 'ok');
    assert.equal(reader.rules[1].count, 0);
    assert.equal(reader.summary.total, 0);
    assert.equal(reader.summary.evaluatedRules, 4);
    assert.equal(reader.summary.unavailableRules, 0);
    assert.equal(reader.partialData, false);
    assert.equal(reader.allClear, true);

    const emptyUser = await addUser('minimal-empty');
    const emptySite = await newSite('allclear-empty');
    await addMember(emptySite, emptyUser.user, 'viewer');
    const unavailable = checked(await response('', { cookie: emptyUser.cookie }));
    assert.deepEqual(unavailable.rules.map(rule => rule.id),
      ['commitments_missed_no_reason', 'task_overdue', 'verification_stalled']);
    assert.equal(unavailable.rules[0].status, 'unavailable');
    assert.equal(unavailable.rules[0].count, null);
    assert.deepEqual(unavailable.rules.map(rule => rule.status), ['unavailable', 'ok', 'ok']);
    assert.equal(unavailable.summary.unavailableRules, 1);
    assert.equal(unavailable.summary.evaluatedRules, 2);
    assert.equal(unavailable.partialData, true);
    assert.equal(unavailable.allClear, false);
  });

  await t.test('partial coverage in scope all marks a rule partial and never allClear', async () => {
    const user = await addUser('partial');
    const siteOk = await newSite('partial-ok');
    const siteMissing = await newSite('partial-missing');
    await addMember(siteOk, user.user, 'viewer');
    await addMember(siteMissing, user.user, 'viewer');
    await grant(siteOk, user.user, 'quality');
    await grant(siteMissing, user.user, 'quality');
    const taskA = await task(siteOk, 'Synthetic partial task');
    await commitment(siteOk, taskA.id, {
      status: 'proposto', promisedDay: day(-1), reasonCode: null, note: null,
    });
    // siteOk has a weekly commitment plan; siteMissing has none.
    const body = checked(await response('rule=commitments_missed_no_reason', { cookie: user.cookie }));
    assert.equal(body.rules.length, 1);
    assert.equal(body.rules[0].status, 'partial');
    assert.equal(body.rules[0].count, 0);
    assert.equal(body.rules[0].unavailableReason, 'no_commitments_in_window');
    assert.equal(body.partialData, true);
    assert.equal(body.allClear, false);
    assert.equal(body.summary.evaluatedRules, 0);
    assert.equal(body.summary.unavailableRules, 1);
    assert.equal(body.scope.accessibleSiteCount, 2);
  });

  await t.test('task_overdue flags an open task past its due day, never a closed, due-today or future one', async () => {
    const site = await newSite('task-overdue');
    const old = await dueTask(site, { title: 'Old overdue', dueDay: day(-9) });
    const boundary = await dueTask(site, { title: 'One day overdue', status: 'in_progress', dueDay: day(-1) });
    const closed = await dueTask(site, { title: 'Closed late', status: 'closed', dueDay: day(-30) });
    const dueToday = await dueTask(site, { title: 'Due today', dueDay: day(0) });
    const future = await dueTask(site, { title: 'Due tomorrow', status: 'blocked', dueDay: day(1) });
    const undated = await dueTask(site, { title: 'No due day' });

    const body = checked(await response(`site_id=${site.id}&rule=task_overdue`));
    assert.equal(body.rules.length, 1);
    const rule = body.rules[0];
    assert.equal(rule.status, 'ok');
    assert.equal(rule.module, 'tasks');
    assert.deepEqual(rule.threshold, { kind: 'overdue_task', days: 0 });
    assert.equal(rule.count, 2);
    // Nine days is past the threshold + 7 escalation, one day is not.
    assert.deepEqual(rule.items.map(item => item.id), [old.id, boundary.id]);
    assert.deepEqual(rule.items.map(item => item.urgency), ['high', 'attention']);
    assert.deepEqual(rule.items.map(item => item.ageDays), [9, 1]);
    const item = rule.items[0];
    assert.equal(item.ruleId, 'task_overdue');
    assert.equal(item.module, 'tasks');
    assert.equal(item.reference, 'Old overdue');
    assert.equal(item.title, 'Old overdue');
    assert.equal(item.status, 'todo');
    assert.equal(item.ageKind, 'since_due');
    assert.equal(item.occurredAt, day(-9));
    assert.deepEqual(item.target, { view: 'tasks', id: old.id });
    assert.deepEqual(item.expectedOwner, { kind: 'role', key: 'owner_or_editor' });
    assert.deepEqual(item.meta, {
      dueDate: day(-9), area: null, company: null,
      executor: 'Synthetic executor', verifier: 'Synthetic verifier',
    });
    for (const skipped of [closed, dueToday, future, undated]) {
      assert.ok(!rule.items.some(entry => entry.id === skipped.id), skipped.title);
    }

    // Threshold from the query: 2 days keeps only the older task, 8 days keeps
    // it inside the escalation window of 8 + 7 days.
    const two = checked(await response(`site_id=${site.id}&rule=task_overdue&task_overdue_days=2`));
    assert.deepEqual(two.rules[0].threshold, { kind: 'overdue_task', days: 2 });
    assert.deepEqual(two.rules[0].items.map(entry => entry.id), [old.id]);
    const eight = checked(await response(`site_id=${site.id}&rule=task_overdue&task_overdue_days=8`));
    assert.deepEqual(eight.rules[0].items.map(entry => entry.id), [old.id]);
    assert.deepEqual(eight.rules[0].items.map(entry => entry.urgency), ['attention']);
    const filtered = checked(await response(
      `site_id=${site.id}&rule=task_overdue&task_overdue_days=2&urgency=high`));
    assert.equal(filtered.rules[0].count, 0);
    // A future due day is not an exception under any flag.
    const futurePlanned = checked(await response(
      `site_id=${site.id}&rule=task_overdue&include_future_planned=true`));
    assert.deepEqual(futurePlanned.rules[0].items.map(entry => entry.id), [old.id, boundary.id]);
    for (const invalid of ['task_overdue_days=-1', 'task_overdue_days=366', 'task_overdue_days=abc']) {
      const result = await response(`site_id=${site.id}&rule=task_overdue&${invalid}`);
      assert.equal(result.status, 400, invalid);
      assert.equal(result.body.code, 'VALIDATION_ERROR');
    }

    const emptySite = await newSite('task-overdue-empty');
    const empty = checked(await response(`site_id=${emptySite.id}&rule=task_overdue`));
    assert.equal(empty.rules[0].status, 'ok');
    assert.equal(empty.rules[0].count, 0);
    assert.equal(empty.partialData, false);

    // Module gate: without the tasks module the rule is omitted, not zero.
    const gated = await addUser('task-overdue-gated');
    await addMember(site, gated.user, 'viewer');
    await deny(site, gated.user, 'tasks');
    const denied = checked(await response(`site_id=${site.id}&rule=task_overdue`, { cookie: gated.cookie }));
    assert.equal(denied.rules.length, 0);
    assert.equal(denied.summary.evaluatedRules, 0);
    assert.equal(denied.partialData, false);
    assert.equal(denied.allClear, false);
  });

  await t.test('verification_stalled needs a recorded passage to to_verify older than the threshold', async () => {
    const site = await newSite('verification-stalled');
    const old = await dueTask(site, { title: 'Old verification', status: 'to_verify' });
    await taskEvent(old.id, { daysAgo: 5 });
    // Two passages: the wait restarted at the latest one, not at the first.
    const restarted = await dueTask(site, { title: 'Restarted verification', status: 'to_verify' });
    await taskEvent(restarted.id, { daysAgo: 10 });
    await taskEvent(restarted.id, { daysAgo: 6 });
    const boundary = await dueTask(site, { title: 'Three days', status: 'to_verify' });
    await taskEvent(boundary.id, { daysAgo: 3 });
    const recent = await dueTask(site, { title: 'Recent verification', status: 'to_verify' });
    await taskEvent(recent.id, { daysAgo: 1 });
    const noEvent = await dueTask(site, { title: 'No recorded passage', status: 'to_verify' });
    const otherStatus = await dueTask(site, { title: 'In progress', status: 'in_progress' });
    await taskEvent(otherStatus.id, { daysAgo: 20 });

    const body = checked(await response(`site_id=${site.id}&rule=verification_stalled`));
    assert.equal(body.rules.length, 1);
    const rule = body.rules[0];
    assert.equal(rule.status, 'ok');
    assert.equal(rule.module, 'tasks');
    assert.deepEqual(rule.threshold, { kind: 'verification_stalled', days: 3 });
    assert.equal(rule.count, 2);
    assert.deepEqual(rule.items.map(item => item.id), [restarted.id, old.id]);
    assert.deepEqual(rule.items.map(item => item.urgency), ['attention', 'attention']);
    assert.deepEqual(rule.items.map(item => item.ageDays), [6, 5]);
    const item = rule.items[0];
    assert.equal(item.ruleId, 'verification_stalled');
    assert.equal(item.module, 'tasks');
    assert.equal(item.reference, 'Restarted verification');
    assert.equal(item.status, 'to_verify');
    assert.equal(item.ageKind, 'since_to_verify');
    assert.equal(item.occurredAt, instant(6));
    assert.deepEqual(item.target, { view: 'tasks', id: restarted.id });
    assert.deepEqual(item.expectedOwner, { kind: 'role', key: 'owner_or_verifier' });
    assert.deepEqual(item.meta, {
      toVerifySince: day(-6), area: null, company: null,
      executor: 'Synthetic executor', verifier: 'Synthetic verifier',
    });
    // Incomplete data is silence, not a signal: no event, no report.
    for (const skipped of [boundary, recent, noEvent, otherStatus]) {
      assert.ok(!rule.items.some(entry => entry.id === skipped.id), skipped.title);
    }

    const two = checked(await response(
      `site_id=${site.id}&rule=verification_stalled&verification_stalled_days=2`));
    assert.deepEqual(two.rules[0].threshold, { kind: 'verification_stalled', days: 2 });
    assert.deepEqual(two.rules[0].items.map(entry => entry.id), [restarted.id, old.id, boundary.id]);
    const six = checked(await response(
      `site_id=${site.id}&rule=verification_stalled&verification_stalled_days=6`));
    assert.equal(six.rules[0].status, 'ok');
    assert.equal(six.rules[0].count, 0);
    const zero = checked(await response(
      `site_id=${site.id}&rule=verification_stalled&verification_stalled_days=0`));
    assert.deepEqual(zero.rules[0].items.map(entry => entry.id), [restarted.id, old.id, boundary.id, recent.id]);
    for (const invalid of ['verification_stalled_days=-1', 'verification_stalled_days=366',
      'verification_stalled_days=abc']) {
      const result = await response(`site_id=${site.id}&rule=verification_stalled&${invalid}`);
      assert.equal(result.status, 400, invalid);
      assert.equal(result.body.code, 'VALIDATION_ERROR');
    }

    const emptySite = await newSite('verification-stalled-empty');
    const empty = checked(await response(`site_id=${emptySite.id}&rule=verification_stalled`));
    assert.equal(empty.rules[0].status, 'ok');
    assert.equal(empty.rules[0].count, 0);

    const gated = await addUser('verification-stalled-gated');
    await addMember(site, gated.user, 'viewer');
    await deny(site, gated.user, 'tasks');
    const denied = checked(await response(
      `site_id=${site.id}&rule=verification_stalled`, { cookie: gated.cookie }));
    assert.equal(denied.rules.length, 0);
    assert.equal(denied.summary.evaluatedRules, 0);
  });

  await t.test('a tie on urgency and age keeps a distinct order between the two task rules', async () => {
    const site = await newSite('task-rules-tie');
    const overdue = await dueTask(site, { title: 'Five days overdue', dueDay: day(-5) });
    const stalled = await dueTask(site, { title: 'Five days in verification', status: 'to_verify' });
    await taskEvent(stalled.id, { daysAgo: 5 });
    const body = checked(await response(`site_id=${site.id}&limit=1`));
    // Both are attention with ageDays 5: the tie is broken by rule priority,
    // and the single capped item is the one of the rule listed first.
    assert.equal(body.summary.total, 1);
    const items = body.rules.flatMap(rule => rule.items);
    assert.deepEqual(items.map(item => item.id), [overdue.id]);
  });

  await t.test('the response publishes the declared coverage and adds no other field', async () => {
    const site = await newSite('coverage');
    const body = checked(await response(`site_id=${site.id}&rule=task_overdue`));
    assert.deepEqual(Object.keys(body), [
      'computedAt', 'scope', 'allClear', 'partialData', 'summary', 'coverage', 'sites', 'rules',
    ]);
    assert.deepEqual(Object.keys(body.rules[0]), [
      'id', 'module', 'status', 'unavailableReason', 'threshold', 'freshness', 'count', 'items',
    ]);
    assert.deepEqual(Object.keys(body.summary), ['total', 'byUrgency', 'evaluatedRules', 'unavailableRules']);
    assert.deepEqual(body.coverage, {
      rules: RULE_CATALOG.map(entry => ({ ...entry })),
      notCovered: NOT_COVERED.map(entry => ({ ...entry })),
      complete: false,
    });
    assert.deepEqual(body.coverage.notCovered.map(area => area.areaKey),
      ['deviations_overdue', 'materials_purchase_orders', 'hse_actions_deadlines']);

    // The catalog is the whole perimeter: a rule filter never shrinks it, and
    // the rules actually evaluated are exactly the ones the catalog declares.
    const unfiltered = checked(await response(`site_id=${site.id}`));
    assert.deepEqual(unfiltered.coverage, body.coverage);
    assert.deepEqual(unfiltered.rules.map(rule => rule.id), RULE_CATALOG.map(entry => entry.id));
    for (const [index, rule] of unfiltered.rules.entries()) {
      assert.equal(rule.module, RULE_CATALOG[index].module, rule.id);
    }
    // An uncovered area is declared, never silently dropped; an all-clear
    // aggregate still says the perimeter is partial.
    const clearSite = await newSite('coverage-clear');
    const clearUser = await addUser('coverage-clear');
    await addMember(clearSite, clearUser.user, 'viewer');
    const clearTask = await task(clearSite, 'Synthetic coverage task');
    await commitment(clearSite, clearTask.id, {
      status: 'proposto', promisedDay: day(-1), reasonCode: null, note: null,
    });
    const clear = checked(await response(`site_id=${clearSite.id}`, { cookie: clearUser.cookie }));
    assert.equal(clear.allClear, true);
    assert.equal(clear.coverage.complete, false);
    // S4-I1: the declared coverage is gated like the rules — the viewer above
    // may read only the three task rules, so only those are declared to them.
    assert.deepEqual(clear.coverage.rules.map(entry => entry.id),
      ['commitments_missed_no_reason', 'task_overdue', 'verification_stalled']);
    assert.equal(clear.coverage.notCovered.length, 3);
  });

  await t.test('capability gating: quality, impacts, workforce_names, progress, documents/registry (S4-I1)', async () => {
    const site = await newSite('capability-gating');
    const secretNcr = await ncr(site, { daysAgo: 9, severity: 'critical', title: 'Secret quality title' });
    const overdueTask = await dueTask(site, { title: 'Visible overdue task', dueDay: day(-3) });
    const stalledTask = await dueTask(site, { title: 'Visible stalled task', status: 'to_verify' });
    await taskEvent(stalledTask.id, { daysAgo: 6 });
    const commitmentTask = await task(site, 'Visible commitment task');
    await commitment(site, commitmentTask.id, {
      promisedDay: day(-4), reasonCode: 'to_determine', note: 'Synthetic pending', closedDaysAgo: 4,
    });
    await db.run(`INSERT INTO cost_impacts (id, site_id, title, status, created_by, created_at)
      VALUES (?, ?, 'Secret impact title', 'open', ?, ?)`,
    randomUUID(), site.id, auth.users.owner.id, instant(2));
    const placeId = await place(site);
    const progressId = await progressItem(site, { plannedStart: null });
    const plannedItp = await itp(site, { status: 'planned', progressItemId: progressId, placeId });
    const readyItp = await itp(site, { status: 'ready', progressItemId: progressId, placeId, daysAgo: 1 });
    const company = await companyRow(site);
    const handoverPlace = await place(site, 'Handover gating zone');
    const punchItem = await punch(site, handoverPlace, company.id, { daysAgo: 1, title: 'Gated punch' });
    await publishHandover(site, 'place', handoverPlace);
    void placeId;

    const absent = (body, secrets) => {
      const dump = JSON.stringify(body);
      for (const secret of secrets) assert.ok(!dump.includes(secret), secret);
    };
    const member = async (label, role, setup) => {
      const user = await addUser(label);
      await addMember(site, user.user, role);
      await setup(user.user);
      return user;
    };

    // Quality OFF (standard preset viewer): API 200, quality sections and
    // coverage entries absent, no NCR data; task sections present.
    const noQuality = await member('gate-no-quality', 'viewer', async () => {});
    const qualityOff = checked(await response(`site_id=${site.id}`, { cookie: noQuality.cookie }));
    assert.deepEqual(qualityOff.rules.map(rule => rule.id).filter(id =>
      ['ncr_open_overdue', 'wir_pending_inspection', 'itp_hold_blocking', 'punch_blocking_open'].includes(id)), []);
    assert.deepEqual(qualityOff.coverage.rules.map(entry => entry.id).filter(id =>
      ['ncr_open_overdue', 'wir_pending_inspection', 'itp_hold_blocking', 'punch_blocking_open'].includes(id)), []);
    absent(qualityOff, [secretNcr.id, 'Secret quality title', plannedItp.id, punchItem.id, 'Secret impact title']);
    assert.equal(qualityOff.claims, undefined);

    // Quality ON (explicit grant): behaviour unchanged for the quality rules.
    const withQuality = await member('gate-quality', 'editor', async user => {
      await grant(site, user, 'quality');
      await grant(site, user, 'workforce_names');
      await grant(site, user, 'documents');
      await grant(site, user, 'registry');
    });
    const qualityOn = checked(await response(`site_id=${site.id}&rule=ncr_open_overdue`, { cookie: withQuality.cookie }));
    assert.deepEqual(qualityOn.rules[0].items.map(item => item.id), [secretNcr.id]);

    // impacts OFF: cost-impact rows never appear in the aggregate, with or
    // without the grant (the aggregate reads no cost source and has no
    // claims section).
    const noImpacts = await member('gate-no-impacts', 'editor', async user => {
      await grant(site, user, 'quality');
      await deny(site, user, 'impacts');
    });
    const impactsOff = checked(await response(`site_id=${site.id}`, { cookie: noImpacts.cookie }));
    assert.equal(impactsOff.status ?? 'ok', 'ok');
    absent(impactsOff, ['Secret impact title', 'claims']);
    assert.equal(impactsOff.claims, undefined);

    // workforce_names OFF: task/commitment sections stay, personal names go.
    const unnamed = await member('gate-unnamed', 'editor', async user => {
      await deny(site, user, 'workforce_names');
    });
    const unnamedBody = checked(await response(`site_id=${site.id}`, { cookie: unnamed.cookie }));
    absent(unnamedBody, ['Synthetic executor', 'Synthetic verifier', 'Synthetic crew']);
    const overdueRule = unnamedBody.rules.find(rule => rule.id === 'task_overdue');
    assert.ok(overdueRule.items.some(item => item.id === overdueTask.id));
    assert.ok(overdueRule.items.every(item => !Object.hasOwn(item.meta, 'executor')
      && !Object.hasOwn(item.meta, 'verifier')));
    const commitmentRule = unnamedBody.rules.find(rule => rule.id === 'commitments_missed_no_reason');
    assert.ok(commitmentRule.items.length > 0);
    assert.ok(commitmentRule.items.every(item => !Object.hasOwn(item.meta, 'responsibleName')));
    // Named again with the grant: names return (owner-equivalent path).
    const namedBody = checked(await response(`site_id=${site.id}&rule=task_overdue`, { cookie: withQuality.cookie }));
    assert.equal(namedBody.rules[0].items[0].meta.executor, 'Synthetic executor');

    // progress OFF (quality ON): planned holds disappear, active holds keep
    // no progress title/plan.
    const noProgress = await member('gate-no-progress', 'editor', async user => {
      await grant(site, user, 'quality');
      await deny(site, user, 'progress');
    });
    const progressOff = checked(await response(`site_id=${site.id}&rule=itp_hold_blocking`, { cookie: noProgress.cookie }));
    assert.deepEqual(progressOff.rules[0].items.map(item => item.id), [readyItp.id]);
    assert.equal(progressOff.rules[0].items[0].meta.progressTitle, null);
    assert.equal(progressOff.rules[0].items[0].meta.plannedStart, null);
    absent(progressOff, ['Synthetic activity']);

    // documents + registry OFF (quality ON): the punch item stays but the
    // handover signal and the registry owner name do not reach it.
    const noDocsRegistry = await member('gate-no-docs', 'editor', async user => {
      await grant(site, user, 'quality');
      await deny(site, user, 'documents');
      await deny(site, user, 'registry');
    });
    const punchOff = checked(await response(`site_id=${site.id}&rule=punch_blocking_open`, { cookie: noDocsRegistry.cookie }));
    const gatedPunch = punchOff.rules[0].items.find(item => item.id === punchItem.id);
    assert.ok(gatedPunch, 'punch item present');
    assert.equal(Object.hasOwn(gatedPunch.meta, 'inPublishedHandover'), false);
    assert.equal(Object.hasOwn(gatedPunch.expectedOwner, 'name'), false);
    assert.notEqual(gatedPunch.urgency, 'critical');
    const punchOn = checked(await response(`site_id=${site.id}&rule=punch_blocking_open`, { cookie: withQuality.cookie }));
    const namedPunch = punchOn.rules[0].items.find(item => item.id === punchItem.id);
    assert.equal(namedPunch.meta.inPublishedHandover, true);
    assert.equal(namedPunch.urgency, 'critical');
  });
});

// Declared metadata against the engine and against the vocabulary the UI ships:
// one catalog entry per rule, no orphan on either side, and every declared id
// known to the interface that has to render it.
test('the rule catalog mirrors the rules and the UI vocabulary knows every declared id', () => {
  assert.deepEqual(RULE_CATALOG.map(entry => entry.id), RULE_DEFS.map(def => def.id));
  assert.deepEqual(RULE_CATALOG.map(entry => entry.module), RULE_DEFS.map(def => def.module));
  assert.deepEqual(RULE_CATALOG.map(entry => entry.id), [...RULE_IDS]);
  assert.equal(new Set(RULE_CATALOG.map(entry => entry.id)).size, RULE_CATALOG.length);
  for (const entry of RULE_CATALOG) {
    assert.deepEqual(Object.keys(entry),
      ['id', 'module', 'defaultUrgency', 'source', 'ownerRoleKey', 'targetView'], entry.id);
    assert.ok(['critical', 'high', 'attention'].includes(entry.defaultUrgency), entry.id);
    assert.ok(entry.source.length > 0, entry.id);
    assert.ok(OWNER_KEYS.includes(entry.ownerRoleKey), `${entry.id}: ${entry.ownerRoleKey}`);
    assert.ok(TARGET_VIEWS.includes(entry.targetView), `${entry.id}: ${entry.targetView}`);
  }
  assert.deepEqual(RULE_CATALOG.filter(entry => entry.id === 'task_overdue').map(entry => ({
    module: entry.module, defaultUrgency: entry.defaultUrgency,
    ownerRoleKey: entry.ownerRoleKey, targetView: entry.targetView,
  })), [{ module: 'tasks', defaultUrgency: 'attention', ownerRoleKey: 'owner_or_editor', targetView: 'tasks' }]);
  assert.deepEqual(RULE_CATALOG.filter(entry => entry.id === 'verification_stalled').map(entry => ({
    module: entry.module, defaultUrgency: entry.defaultUrgency,
    ownerRoleKey: entry.ownerRoleKey, targetView: entry.targetView,
  })), [{ module: 'tasks', defaultUrgency: 'attention', ownerRoleKey: 'owner_or_verifier', targetView: 'tasks' }]);

  assert.deepEqual(NOT_COVERED.map(area => area.areaKey), [...NOT_COVERED_AREAS]);
  const reasons = new Set(), priorities = new Set();
  for (const area of NOT_COVERED) {
    assert.deepEqual(Object.keys(area), ['areaKey', 'reason', 'priority'], area.areaKey);
    assert.ok(NOT_COVERED_REASONS.includes(area.reason), `${area.areaKey}: ${area.reason}`);
    assert.ok(NOT_COVERED_PRIORITIES.includes(area.priority), `${area.areaKey}: ${area.priority}`);
    reasons.add(area.reason);
    priorities.add(area.priority);
  }
  assert.equal(NOT_COVERED.length, 3);
  assert.ok(NOT_COVERED.length > 0, 'the declared perimeter is not complete yet');
  assert.ok(reasons.has('not_implemented') && reasons.has('needs_model'));
  assert.ok(priorities.has('medium'));
});

// Seed-level regression on the fixture the demo actually ships: the IT site
// carries certifications already expired at the reference day and several still
// valid or future ones. The rule must list exactly the expired ones.
test('Northline IT site: the HSE rule lists exactly the expired certifications at the reference day',
  t => withDemoEnvironment(async () => {
    const db = await wbsDatabase(t, 'sqlite');
    await provisionDemoFixture(db);
    await apply(db, { password: randomBytes(24).toString('base64url') });
    const referenceDay = plan().referenceDay;
    const site = await db.get("SELECT * FROM sites WHERE code = 'NL-IT-01'");
    const owner = await db.get('SELECT * FROM users WHERE email = ?',
      `owner.${site.jurisdiction.toLowerCase()}@northline.invalid`);
    const body = await computeExceptions(db, { id: owner.id },
      { site_id: site.id, rule: 'hse_certification_expired' }, { now: `${referenceDay}T12:00:00.000Z` });
    assert.equal(body.sites[0].operationalDate, referenceDay);
    const rule = body.rules[0];
    assert.equal(rule.status, 'ok');
    assert.equal(rule.count, 3);
    assert.deepEqual(rule.items.map(item => item.ageDays), [45, 16, 7]);
    assert.deepEqual(rule.items.map(item => item.urgency), ['attention', 'attention', 'attention']);
    assert.ok(rule.items.every(item => item.ageKind === 'since_expiry' && item.module === 'hse'));
    assert.ok(rule.items.every(item => item.meta.expiresOn < referenceDay));
    const rows = await db.all('SELECT id, expires_on FROM employee_certifications WHERE site_id = ?', site.id);
    const expired = new Set(rows
      .filter(row => String(row.expires_on).slice(0, 10) < referenceDay)
      .map(row => row.id));
    assert.equal(expired.size, 3);
    assert.deepEqual(new Set(rule.items.map(item => item.id)), expired);

    const later = await computeExceptions(db, { id: owner.id },
      { site_id: site.id, rule: 'hse_certification_expired', hse_certification_days: 30 },
      { now: `${referenceDay}T12:00:00.000Z` });
    assert.deepEqual(later.rules[0].items.map(item => item.ageDays), [45]);
  }));
