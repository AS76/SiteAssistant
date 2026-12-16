import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { createSite } from '../server/repository.mjs';
import { createServer } from '../server/http.mjs';
import { listAuditEvents, countAuditEvents, appendAuditEvent } from '../server/audit.mjs';
import { listCertifications, createCertification, updateCertification, deleteCertification,
  certificationStatus, certificationSummary, reminderWindow, CERT_CATEGORIES } from '../server/certifications.mjs';
import { translatePlaceholders } from '../server/storage/pg.mjs';
import { migrate } from '../server/migrations/index.mjs';
import { authFixture, requestListener } from './helpers/auth.mjs';
import { isPg, openTestDb, openSqliteTestDb } from './helpers/db.mjs';

async function database(t, driver) {
  if (driver === 'sqlite' || isPg) {
    const fixture = await (driver === 'sqlite' ? openSqliteTestDb() : openTestDb());
    t.after(fixture.close);
    return fixture.db;
  }
  const pg = new PGlite();
  t.after(() => pg.close());
  const adapt = connection => ({
    exec: sql => connection.exec(sql),
    all: async (sql, ...values) => (await connection.query(translatePlaceholders(sql), values)).rows,
    get: async (sql, ...values) => (await connection.query(translatePlaceholders(sql), values)).rows[0],
    run: async (sql, ...values) => ({ rowCount: (await connection.query(translatePlaceholders(sql), values)).affectedRows }),
    isUniqueViolation: error => error.code === '23505',
  });
  const db = { ...adapt(pg), transaction: fn => pg.transaction(tx => fn(adapt(tx))) };
  await migrate(db, { driver });
  return db;
}

const offsetDate = days => {
  const value = new Date();
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
};

test('reminderWindow reads the site setting, keeps 0 and lets an explicit value win', t => {
  // Unset settings are the only case that falls back to 30 days.
  t.assert.strictEqual(reminderWindow(undefined), 30);
  t.assert.strictEqual(reminderWindow(null), 30);
  t.assert.strictEqual(reminderWindow(''), 30);
  // A configured value is used as it is, including the special 0.
  t.assert.strictEqual(reminderWindow(5), 5);
  t.assert.strictEqual(reminderWindow(0), 0);
  t.assert.strictEqual(reminderWindow(0, ''), 0);
  // An explicit request wins over the setting.
  t.assert.strictEqual(reminderWindow(5, 12), 12);
  t.assert.strictEqual(reminderWindow(0, 7), 7);
  t.assert.strictEqual(reminderWindow(5, '0'), 0);
});

for (const driver of ['sqlite', 'pg']) test(`Employee certifications ${driver}`, async t => {
  const db = await database(t, driver);
  const { users, cookies } = await authFixture(db);
  const api = requestListener(createServer(db));
  const error = (status, code) => ({ status, code });

  const fixture = async () => {
    const site = await createSite(db, { code: randomUUID(), name: 'Synthetic certifications site' });
    for (const role of ['owner', 'editor', 'verifier', 'viewer']) {
      await db.run('INSERT INTO site_members VALUES (?, ?, ?)', site.id, users[role].id, role);
    }
    const employeeId = randomUUID();
    await db.run(`INSERT INTO employees (id, site_id, employee_no, first_name, last_name, created_at)
      VALUES (?, ?, 'SYN-1', 'Synthetic', 'Worker', ?)`, employeeId, site.id, new Date().toISOString());
    return {
      site, employeeId,
      create: (input = {}, user = users.editor) => createCertification(db, {
        siteId: site.id, employeeId, name: 'Synthetic certificate', category: 'qualification', ...input,
      }, user),
      list: (filters = {}, user = users.editor) => listCertifications(db, { siteId: site.id, ...filters }, user),
    };
  };

  await t.test('status is derived from the expiry date, never stored', async () => {
    const today = '2026-11-11';
    t.assert.deepStrictEqual(certificationStatus(null, today), { status: 'no_expiry', days_left: null });
    t.assert.deepStrictEqual(certificationStatus('2026-11-10', today), { status: 'expired', days_left: -1 });
    t.assert.deepStrictEqual(certificationStatus('2026-11-11', today), { status: 'expiring', days_left: 0 });
    t.assert.deepStrictEqual(certificationStatus('2026-12-11', today), { status: 'expiring', days_left: 30 });
    t.assert.deepStrictEqual(certificationStatus('2026-12-12', today), { status: 'valid', days_left: 31 });
    t.assert.deepStrictEqual(certificationStatus('2026-12-11', today, 10), { status: 'valid', days_left: 30 });
  });

  await t.test('create, read, filter and isolation between sites', async t => {
    const f = await fixture(), other = await fixture();
    const expired = await f.create({ name: 'Expired check', category: 'other', expiresOn: offsetDate(-5), outcome: ' Idoneo ' });
    const expiring = await f.create({ name: 'Lapsing licence', category: 'qualification', expiresOn: offsetDate(4) });
    const valid = await f.create({ name: 'Fresh training', category: 'training', expiresOn: offsetDate(900) });
    const permanent = await f.create({ name: 'No expiry course', category: 'other' });
    await other.create({ name: 'Other site certificate' });

    t.assert.strictEqual(expired.status, 'expired');
    t.assert.strictEqual(expired.outcome, 'Idoneo');
    t.assert.strictEqual(expiring.status, 'expiring');
    t.assert.strictEqual(valid.status, 'valid');
    t.assert.strictEqual(permanent.status, 'no_expiry');
    t.assert.strictEqual(permanent.expires_on, null);

    t.assert.deepStrictEqual((await f.list()).map(row => row.id), [expired.id, expiring.id, valid.id, permanent.id]);
    t.assert.deepStrictEqual((await f.list({ status: 'expiring' })).map(row => row.id), [expiring.id]);
    t.assert.deepStrictEqual((await f.list({ category: 'other' })).map(row => row.id), [expired.id, permanent.id]);
    t.assert.deepStrictEqual((await f.list({ employeeId: f.employeeId })).length, 4);
    t.assert.deepStrictEqual((await f.list({ within: 0 })).map(row => row.status), ['expired', 'valid', 'valid', 'no_expiry']);
    t.assert.deepStrictEqual(await certificationSummary(db, { siteId: f.site.id }, users.editor),
      { counts: { expired: 1, expiring: 1, valid: 1, no_expiry: 1 }, total: 4 });
    t.assert.ok(!(await f.list()).some(row => row.name === 'Other site certificate'));
  });

  await t.test('validation, role checks and unauthenticated access', async t => {
    const f = await fixture();
    const cert = await f.create({ name: 'Initial', category: 'training', expiresOn: offsetDate(100) });
    for (const invalid of [
      () => f.create({ category: 'unknown' }),
      () => f.create({ name: '   ' }),
      () => f.create({ name: 'x'.repeat(121) }),
      () => f.create({ category: 'other', name: 'Bad date', expiresOn: '2026-02-30' }),
      () => f.create({ category: 'other', name: 'Bad order', issuedOn: offsetDate(10), expiresOn: offsetDate(5) }),
      () => f.create({ name: 'Wrong employee', employeeId: randomUUID() }),
      () => f.create({ siteId: 'not-a-uuid' }),
      () => updateCertification(db, cert.id, { category: 'unknown' }, users.editor),
      () => f.list({ status: 'unknown' }),
      () => f.list({ category: 'unknown' }),
      () => f.list({ within: 400 }),
      () => f.list({ within: 1.5 }),
      () => updateCertification(db, 'not-a-uuid', {}, users.editor),
    ]) await t.assert.rejects(invalid, error(400, 'CERT_INVALID'));
    await t.assert.rejects(updateCertification(db, randomUUID(), {}, users.editor), error(404, 'CERT_NOT_FOUND'));
    await t.assert.rejects(deleteCertification(db, randomUUID(), users.editor), error(404, 'CERT_NOT_FOUND'));

    for (const call of [
      () => f.create({}, users.viewer),
      () => updateCertification(db, cert.id, { name: 'Denied' }, users.viewer),
      () => deleteCertification(db, cert.id, users.viewer),
      () => f.list({}, users.viewer),
    ]) await t.assert.rejects(call, error(403, 'CERT_FORBIDDEN'));
    // A verifier reads (site fitness checks) but does not write.
    t.assert.strictEqual((await f.list({}, users.verifier)).length, 1);
    await t.assert.rejects(() => f.create({}, users.verifier), error(403, 'CERT_FORBIDDEN'));

    for (const call of [
      () => f.list({}, null),
      () => createCertification(db, { siteId: f.site.id, employeeId: f.employeeId, name: 'No session' }, null),
      () => updateCertification(db, cert.id, {}, null),
      () => deleteCertification(db, cert.id, null),
    ]) await t.assert.rejects(call, error(401, 'UNAUTHENTICATED'));

    const changed = await updateCertification(db, cert.id.toUpperCase(), { expiresOn: offsetDate(200), notes: ' Updated ' }, users.editor);
    t.assert.strictEqual(changed.expires_on, offsetDate(200));
    t.assert.strictEqual(changed.notes, 'Updated');
    t.assert.strictEqual(changed.name, 'Initial');
    t.assert.strictEqual(await updateCertification(db, cert.id, { expiresOn: null }, users.editor).then(row => row.status), 'no_expiry');

    await deleteCertification(db, cert.id, users.owner);
    t.assert.deepStrictEqual(await f.list(), []);
  });

  await t.test('HTTP routes, filters, summary and error codes', async t => {
    const f = await fixture();
    const created = await api('/api/certifications', { method: 'POST', cookie: cookies.editor,
      body: { site_id: f.site.id, employee_id: f.employeeId, name: 'HTTP certificate', category: 'qualification', expires_on: offsetDate(4) } });
    t.assert.strictEqual(created.status, 201);
    t.assert.strictEqual(created.body.status, 'expiring');
    t.assert.strictEqual(created.body.site_id, f.site.id);

    const listed = await api(`/api/certifications?site_id=${f.site.id}&status=expiring`, { cookie: cookies.verifier });
    t.assert.strictEqual(listed.status, 200);
    t.assert.deepStrictEqual(listed.body.map(row => row.id), [created.body.id]);
    const camel = await api(`/api/certifications?siteId=${f.site.id}&status=expiring`, { cookie: cookies.editor });
    t.assert.strictEqual(camel.status, 200);
    const summary = await api(`/api/certifications?site_id=${f.site.id}&summary=1`, { cookie: cookies.editor });
    t.assert.deepStrictEqual(summary.body, { counts: { expired: 0, expiring: 1, valid: 0, no_expiry: 0 }, total: 1 });

    const patched = await api(`/api/certifications/${created.body.id}`, { method: 'PATCH', cookie: cookies.editor,
      body: { name: 'HTTP certificate updated', expires_on: offsetDate(-1) } });
    t.assert.strictEqual(patched.status, 200);
    t.assert.strictEqual(patched.body.status, 'expired');
    const removed = await api(`/api/certifications/${created.body.id}`, { method: 'DELETE', cookie: cookies.editor });
    t.assert.strictEqual(removed.status, 200);
    t.assert.deepStrictEqual(await api(`/api/certifications?site_id=${f.site.id}`, { cookie: cookies.editor }).then(r => r.body), []);

    for (const [request, status, code] of [
      [() => api('/api/certifications', { method: 'POST', cookie: cookies.viewer, body: { site_id: f.site.id, employee_id: f.employeeId, name: 'Denied' } }), 403, 'CERT_FORBIDDEN'],
      [() => api(`/api/certifications?site_id=${f.site.id}`, { cookie: cookies.viewer }), 403, 'CERT_FORBIDDEN'],
      [() => api('/api/certifications', { method: 'POST', cookie: cookies.editor, body: { site_id: f.site.id, employee_id: f.employeeId, name: 'Bad', category: 'unknown' } }), 400, 'CERT_INVALID'],
      [() => api(`/api/certifications?site_id=${f.site.id}&status=unknown`, { cookie: cookies.editor }), 400, 'CERT_INVALID'],
      [() => api(`/api/certifications?site_id=${randomUUID()}`, { cookie: cookies.editor }), 404, 'SITE_NOT_FOUND'],
    ]) {
      const response = await request();
      t.assert.strictEqual(response.status, status);
      t.assert.strictEqual(response.body.code, code);
    }
  });

  await t.test('reminders follow the site lead days, include the boundary and exclude expired rows', async t => {
    const f = await fixture();
    const readSite = () => api(`/api/sites/${f.site.id}`, { cookie: cookies.editor });
    t.assert.strictEqual((await readSite()).status, 200);
    t.assert.strictEqual((await readSite()).body.certification_reminder_days, 5);

    const inside = await f.create({ name: 'Inside lead', expiresOn: offsetDate(4) });
    const atLead = await f.create({ name: 'At lead', expiresOn: offsetDate(5) });
    const outside = await f.create({ name: 'Beyond lead', expiresOn: offsetDate(6) });
    const expired = await f.create({ name: 'Expired', expiresOn: offsetDate(-1) });
    const permanent = await f.create({ name: 'Permanent' });
    const reminder = (cookie = cookies.verifier) => api(`/api/certifications/expiring?site_id=${f.site.id}`, { cookie });
    const ids = response => response.body.map(row => row.id);

    const initial = await reminder();
    t.assert.strictEqual(initial.status, 200);
    t.assert.deepStrictEqual(ids(initial), [inside.id, atLead.id]);
    for (const excluded of [expired, outside, permanent]) t.assert.ok(!ids(initial).includes(excluded.id));
    t.assert.deepStrictEqual(ids(await reminder(cookies.editor)), [inside.id, atLead.id]);
    t.assert.deepStrictEqual(ids(await reminder(cookies.owner)), [inside.id, atLead.id]);

    const narrow = await api(`/api/sites/${f.site.id}`, { method: 'PATCH', cookie: cookies.owner,
      body: { certification_reminder_days: 4 } });
    t.assert.strictEqual(narrow.status, 200);
    t.assert.strictEqual(narrow.body.certification_reminder_days, 4);
    t.assert.deepStrictEqual(ids(await reminder()), [inside.id]);

    const disabled = await api(`/api/sites/${f.site.id}`, { method: 'PATCH', cookie: cookies.owner,
      body: { certification_reminder_days: 0 } });
    t.assert.strictEqual(disabled.status, 200);
    t.assert.strictEqual(disabled.body.certification_reminder_days, 0);
    t.assert.deepStrictEqual((await reminder()).body, []);
    t.assert.strictEqual((await readSite()).body.certification_reminder_days, 0);

    // Settings remain owner-only and the reminder list stays read-only for the
    // roles that already read certifications.
    t.assert.strictEqual((await api(`/api/sites/${f.site.id}`, { method: 'PATCH', cookie: cookies.editor,
      body: { certification_reminder_days: 10 } })).status, 403);
    const forbidden = await reminder(cookies.viewer);
    t.assert.strictEqual(forbidden.status, 403);
    t.assert.strictEqual(forbidden.body.code, 'CERT_FORBIDDEN');
    const anonymous = await api(`/api/certifications/expiring?site_id=${f.site.id}`);
    t.assert.strictEqual(anonymous.status, 401);
    t.assert.strictEqual(anonymous.body.code, 'AUTH_REQUIRED');
    for (const value of [-1, 1.5, '5', 400]) {
      const response = await api(`/api/sites/${f.site.id}`, { method: 'PATCH', cookie: cookies.owner,
        body: { certification_reminder_days: value } });
      t.assert.strictEqual(response.status, 400);
      t.assert.strictEqual(response.body.code, 'VALIDATION_ERROR');
    }
  });

  await t.test('the list, the counters and the panel share the site window', async t => {
    const f = await fixture();
    const seven = await f.create({ name: 'Seven days', expiresOn: offsetDate(7) });
    const three = await f.create({ name: 'Three days', expiresOn: offsetDate(3) });
    const statuses = async (filters = {}) => Object.fromEntries((await f.list(filters)).map(row => [row.id, row.status]));
    const panel = () => api(`/api/certifications/expiring?site_id=${f.site.id}`, { cookie: cookies.verifier });
    const summary = () => api(`/api/certifications?site_id=${f.site.id}&summary=1`, { cookie: cookies.editor });

    // The column default is 5 days: a 7-day certificate is valid, a 3-day one is expiring.
    t.assert.deepStrictEqual(await statuses(), { [three.id]: 'expiring', [seven.id]: 'valid' });
    t.assert.deepStrictEqual(await certificationSummary(db, { siteId: f.site.id }, users.editor),
      { counts: { expired: 0, expiring: 1, valid: 1, no_expiry: 0 }, total: 2 });
    t.assert.deepStrictEqual((await panel()).body.map(row => row.id), [three.id]);

    // The owner widens the window: counters, Status column and panel move together.
    t.assert.strictEqual((await api(`/api/sites/${f.site.id}`, { method: 'PATCH', cookie: cookies.owner,
      body: { certification_reminder_days: 10 } })).status, 200);
    t.assert.deepStrictEqual(await statuses(), { [three.id]: 'expiring', [seven.id]: 'expiring' });
    t.assert.deepStrictEqual((await panel()).body.map(row => row.id), [three.id, seven.id]);
    t.assert.deepStrictEqual((await summary()).body,
      { counts: { expired: 0, expiring: 2, valid: 0, no_expiry: 0 }, total: 2 });

    // An explicit within still wins over the site setting, for list and summary.
    t.assert.deepStrictEqual(await statuses({ within: 2 }), { [three.id]: 'valid', [seven.id]: 'valid' });
    t.assert.deepStrictEqual((await api(`/api/certifications?site_id=${f.site.id}&summary=1&within=2`,
      { cookie: cookies.editor })).body, { counts: { expired: 0, expiring: 0, valid: 2, no_expiry: 0 }, total: 2 });
  });

  await t.test('a zero window disables the alerts and keeps future and past rows apart', async t => {
    const f = await fixture();
    const todayRow = await f.create({ name: 'Expires today', expiresOn: offsetDate(0) });
    const past = await f.create({ name: 'Already expired', expiresOn: offsetDate(-2) });
    const future = await f.create({ name: 'Still valid', expiresOn: offsetDate(1) });
    t.assert.strictEqual((await api(`/api/sites/${f.site.id}`, { method: 'PATCH', cookie: cookies.owner,
      body: { certification_reminder_days: 0 } })).status, 200);

    const rows = new Map((await f.list()).map(row => [row.id, row]));
    // Zero is not a zero-day window: nothing is "expiring", not even today's expiry.
    t.assert.strictEqual(rows.get(todayRow.id).status, 'valid');
    t.assert.strictEqual(rows.get(todayRow.id).days_left, 0);
    t.assert.strictEqual(rows.get(future.id).status, 'valid');
    t.assert.strictEqual(rows.get(past.id).status, 'expired');
    t.assert.deepStrictEqual(await f.list({ status: 'expiring' }), []);
    t.assert.deepStrictEqual(await f.list({ within: 0 }).then(list => list.map(row => row.status)),
      ['expired', 'valid', 'valid']);
    t.assert.deepStrictEqual(await certificationSummary(db, { siteId: f.site.id }, users.editor),
      { counts: { expired: 1, expiring: 0, valid: 2, no_expiry: 0 }, total: 3 });
    t.assert.deepStrictEqual((await api(`/api/certifications/expiring?site_id=${f.site.id}`, { cookie: cookies.verifier })).body, []);

    // An explicit window overrides the disabled setting, for the list as well.
    t.assert.deepStrictEqual((await f.list({ within: 1 })).map(row => row.status).sort(),
      ['expired', 'expiring', 'expiring']);
  });

  // The write response must already carry the status the next list will show:
  // a fixed 30-day window would contradict a 5-, 0- or 45-day site setting.
  await t.test('create and update answer with the site window, not a fixed 30 days', async t => {
    const setWindow = async (f, value) => {
      const response = await api(`/api/sites/${f.site.id}`, { method: 'PATCH', cookie: cookies.owner,
        body: { certification_reminder_days: value } });
      t.assert.strictEqual(response.status, 200);
      t.assert.strictEqual(response.body.certification_reminder_days, value);
    };
    const post = (f, days) => api('/api/certifications', { method: 'POST', cookie: cookies.editor,
      body: { site_id: f.site.id, employee_id: f.employeeId, name: `Expires in ${days} days`,
        category: 'qualification', expires_on: offsetDate(days) } });
    const listedStatus = async (f, id) => (await f.list()).find(row => row.id === id).status;

    // 5-day window: 7 days is valid, 3 days is expiring, and the list agrees.
    const five = await fixture();
    await setWindow(five, 5);
    const inSeven = await post(five, 7);
    t.assert.strictEqual(inSeven.status, 201);
    t.assert.strictEqual(inSeven.body.status, 'valid');
    t.assert.strictEqual(inSeven.body.days_left, 7);
    t.assert.strictEqual(await listedStatus(five, inSeven.body.id), 'valid');
    const inThree = await post(five, 3);
    t.assert.strictEqual(inThree.body.status, 'expiring');
    t.assert.strictEqual(await listedStatus(five, inThree.body.id), 'expiring');

    // 0 disables the alerts: a certificate expiring today is valid, not expiring.
    const off = await fixture();
    await setWindow(off, 0);
    const todayRow = await post(off, 0);
    t.assert.strictEqual(todayRow.body.status, 'valid');
    t.assert.strictEqual(todayRow.body.days_left, 0);
    t.assert.strictEqual(await listedStatus(off, todayRow.body.id), 'valid');

    // A window wider than the old hard-coded 30 days is used as it is.
    const wide = await fixture();
    await setWindow(wide, 45);
    const inForty = await post(wide, 40);
    t.assert.strictEqual(inForty.body.status, 'expiring');
    t.assert.strictEqual(inForty.body.days_left, 40);
    t.assert.strictEqual(await listedStatus(wide, inForty.body.id), 'expiring');

    // PATCH answers with the window-derived status: no re-read needed.
    const patched = await api(`/api/certifications/${inSeven.body.id}`, { method: 'PATCH', cookie: cookies.editor,
      body: { expires_on: offsetDate(2) } });
    t.assert.strictEqual(patched.status, 200);
    t.assert.strictEqual(patched.body.status, 'expiring');
    t.assert.strictEqual(patched.body.days_left, 2);
  });

  await t.test('migration is idempotent and every category is accepted', async t => {
    const f = await fixture();
    for (const category of CERT_CATEGORIES) await f.create({ name: `Category ${category}`, category });
    t.assert.deepStrictEqual((await f.list()).map(row => row.category).sort(), [...CERT_CATEGORIES].sort());
    t.assert.deepStrictEqual([...CERT_CATEGORIES].sort(), ['other', 'qualification', 'training'],
      'the active categories are qualification, training and other');
    t.assert.strictEqual(await migrate(db, { driver }), 0);
  });

  await t.test('the excluded structured medical category is refused by validation and by the database', async t => {
    const f = await fixture();
    for (const call of [
      () => f.create({ category: 'medical' }),
      () => f.list({ category: 'medical' }),
      () => f.create({ category: 'medical', name: 'Blocked' }),
    ]) await t.assert.rejects(call, error(400, 'CERT_INVALID'));
    const cert = await f.create({ name: 'Active qualification' });
    await t.assert.rejects(() => updateCertification(db, cert.id, { category: 'medical' }, users.editor),
      error(400, 'CERT_INVALID'));
    const response = await api(`/api/certifications?site_id=${f.site.id}&category=medical`, { cookie: cookies.editor });
    t.assert.strictEqual(response.status, 400);
    t.assert.strictEqual(response.body.code, 'CERT_INVALID');

    // The database says no as well: direct SQL writes cannot bypass the API.
    const at = new Date().toISOString();
    await t.assert.rejects(() => db.run(`INSERT INTO employee_certifications
        (id, site_id, employee_id, category, name, created_at, updated_at)
        VALUES (?, ?, ?, 'medical', 'Blocked medical', ?, ?)`, randomUUID(), f.site.id, f.employeeId, at, at),
      /cannot be medical/);
    await t.assert.rejects(() => db.run('UPDATE employee_certifications SET category = ? WHERE id = ?', 'medical', cert.id),
      /cannot be medical/);
    // Updates that do not touch the category keep working, the soft delete included.
    await db.run('UPDATE employee_certifications SET name = ? WHERE id = ?', 'Renamed qualification', cert.id);
    t.assert.strictEqual((await f.list()).find(row => row.id === cert.id).name, 'Renamed qualification');
    await db.run('UPDATE employee_certifications SET deleted_at = ? WHERE id = ?', at, cert.id);
    t.assert.deepStrictEqual(await f.list(), []);
  });

  await t.test('legacy medical rows are preserved in the database but hidden and opaque to the API', async t => {
    const f = await fixture();
    const legacyId = randomUUID();
    const at = new Date().toISOString();
    // Migration 114 refuses new medical rows, so a legacy row can only predate
    // it: drop the insert guard to simulate a database that already holds one.
    await db.exec(driver === 'sqlite'
      ? 'DROP TRIGGER employee_certifications_medical_insert_guard'
      : 'DROP TRIGGER employee_certifications_medical_insert_guard ON employee_certifications');
    await db.run(`INSERT INTO employee_certifications
        (id, site_id, employee_id, category, name, issuer, issued_on, expires_on, outcome, notes, created_at, updated_at)
        VALUES (?, ?, ?, 'medical', 'Legacy check', 'Synthetic occupational health provider', ?, ?, 'Idoneo', NULL, ?, ?)`,
    legacyId, f.site.id, f.employeeId, offsetDate(-370), offsetDate(-5), at, at);
    const active = await f.create({ name: 'Active qualification', category: 'qualification', expiresOn: offsetDate(4) });

    // The list, the summary and the expiring panel never expose the legacy row.
    t.assert.deepStrictEqual((await f.list()).map(row => row.id), [active.id]);
    t.assert.deepStrictEqual((await f.list({ category: 'qualification' })).map(row => row.id), [active.id]);
    t.assert.deepStrictEqual(await certificationSummary(db, { siteId: f.site.id }, users.editor),
      { counts: { expired: 0, expiring: 1, valid: 0, no_expiry: 0 }, total: 1 });
    const expiring = await api(`/api/certifications/expiring?site_id=${f.site.id}`, { cookie: cookies.verifier });
    t.assert.strictEqual(expiring.status, 200);
    t.assert.deepStrictEqual(expiring.body.map(row => row.id), [active.id]);

    // Direct API writes on the legacy id answer the opaque not-found and change nothing.
    for (const call of [
      () => api(`/api/certifications/${legacyId}`, { method: 'PATCH', cookie: cookies.editor, body: { name: 'Exposed' } }),
      () => api(`/api/certifications/${legacyId}`, { method: 'DELETE', cookie: cookies.editor }),
    ]) {
      const response = await call();
      t.assert.strictEqual(response.status, 404);
      t.assert.strictEqual(response.body.code, 'CERT_NOT_FOUND');
    }
    const stored = await db.get(`SELECT id, site_id, employee_id, category, name, issuer,
        CAST(issued_on AS TEXT) AS issued_on, CAST(expires_on AS TEXT) AS expires_on,
        outcome, notes, deleted_at FROM employee_certifications WHERE id = ?`, legacyId);
    t.assert.deepStrictEqual({ ...stored }, {
      id: legacyId, site_id: f.site.id, employee_id: f.employeeId, category: 'medical', name: 'Legacy check',
      issuer: 'Synthetic occupational health provider', issued_on: offsetDate(-370), expires_on: offsetDate(-5),
      outcome: 'Idoneo', notes: null, deleted_at: null,
    });
  });

  await t.test('legacy medical certification audit events are hidden from every read and count but preserved', async t => {
    const f = await fixture();
    const at = new Date().toISOString();
    // Simulate legacy rows that predate the migration guard.
    await db.exec(driver === 'sqlite'
      ? 'DROP TRIGGER IF EXISTS employee_certifications_medical_insert_guard'
      : 'DROP TRIGGER IF EXISTS employee_certifications_medical_insert_guard ON employee_certifications');
    const legacyRow = (id, overrides = {}) => ({
      id, site_id: f.site.id, employee_id: f.employeeId, category: 'medical', name: 'Legacy medical check',
      issuer: 'Synthetic occupational health provider', issued_on: offsetDate(-370), expires_on: offsetDate(-5),
      outcome: 'Idoneo', notes: null, created_at: at, updated_at: at, deleted_at: null, ...overrides,
    });
    const liveId = randomUUID();
    const deletedId = randomUUID();
    const live = legacyRow(liveId);
    const deleted = legacyRow(deletedId, { name: 'Legacy deleted medical check' });
    await db.run(`INSERT INTO employee_certifications
        (id, site_id, employee_id, category, name, issuer, issued_on, expires_on, outcome, notes, created_at, updated_at)
        VALUES (?, ?, ?, 'medical', ?, ?, ?, ?, ?, NULL, ?, ?)`,
    liveId, f.site.id, f.employeeId, live.name, live.issuer, live.issued_on, live.expires_on, live.outcome, at, at);
    await db.run(`INSERT INTO employee_certifications
        (id, site_id, employee_id, category, name, issuer, issued_on, expires_on, outcome, notes, created_at, updated_at, deleted_at)
        VALUES (?, ?, ?, 'medical', ?, ?, ?, ?, ?, NULL, ?, ?, ?)`,
    deletedId, f.site.id, f.employeeId, deleted.name, deleted.issuer, deleted.issued_on, deleted.expires_on,
    deleted.outcome, at, at, at);
    const hiddenAudit = [];
    const recordHidden = async input => {
      await appendAuditEvent(db, input);
      const row = await db.get(`SELECT id FROM audit_events WHERE site_id = ? AND entity_type = 'certification'
        AND entity_id = ? ORDER BY at DESC, id DESC LIMIT 1`, f.site.id, input.entityId ?? (input.before ?? input.after).id);
      hiddenAudit.push(row.id);
    };
    const eventAt = n => new Date(Date.UTC(2026, 0, 1, 0, 0, n)).toISOString();
    await recordHidden({ entityType: 'certification', action: 'create', after: live, actor: users.editor.id, at: eventAt(1) });
    await recordHidden({ entityType: 'certification', action: 'update', before: live,
      after: { ...live, notes: 'Synthetic legacy note' }, actor: users.editor.id, at: eventAt(2) });
    await recordHidden({ entityType: 'certification', action: 'create', after: deleted, actor: users.editor.id, at: eventAt(3) });
    await recordHidden({ entityType: 'certification', action: 'update', before: deleted,
      after: { ...deleted, name: 'Legacy updated medical check' }, actor: users.editor.id, at: eventAt(4) });
    await recordHidden({ entityType: 'certification', action: 'delete', before: deleted, actor: users.editor.id, at: eventAt(5) });
    // Orphan snapshots whose employee_certifications row no longer exists.
    const orphanId = randomUUID();
    await recordHidden({ entityType: 'certification', action: 'create', entityId: orphanId,
      after: legacyRow(orphanId, { name: 'Orphan medical snapshot' }), actor: users.editor.id, at: eventAt(6) });
    await recordHidden({ entityType: 'certification', action: 'update', entityId: orphanId,
      before: legacyRow(orphanId, { category: 'medical' }),
      after: legacyRow(orphanId, { category: 'qualification' }), actor: users.editor.id, at: eventAt(7) });

    const qualification = await f.create({ name: 'Active qualification', category: 'qualification', expiresOn: offsetDate(4) });
    await updateCertification(db, qualification.id, { notes: 'Synthetic updated qualification' }, users.editor);
    const training = await f.create({ name: 'Active training', category: 'training', expiresOn: offsetDate(100) });
    const visibleAudit = await db.all(`SELECT id, action FROM audit_events
      WHERE site_id = ? AND entity_type = 'certification' AND entity_id IN (?, ?) ORDER BY at DESC, id DESC`,
    f.site.id, qualification.id, training.id);
    t.assert.strictEqual(visibleAudit.length, 3);

    const storedBefore = await db.all(`SELECT id, site_id, entity_type, entity_id, action, at, actor, changes
      FROM audit_events WHERE site_id = ? ORDER BY id`, f.site.id);
    const legacyRowsBefore = await db.all(`SELECT id, category, name, deleted_at FROM employee_certifications
      WHERE id IN (?, ?) ORDER BY id`, liveId, deletedId);

    const filtered = await listAuditEvents(db, { siteId: f.site.id, entityType: 'certification' }, users.owner);
    t.assert.deepStrictEqual(new Set(filtered.map(event => event.id)),
      new Set(visibleAudit.map(event => event.id)));
    t.assert.strictEqual(filtered.length, 3);
    const unfiltered = await listAuditEvents(db, { siteId: f.site.id }, users.owner);
    t.assert.deepStrictEqual(new Set(unfiltered.map(event => event.id)),
      new Set(visibleAudit.map(event => event.id)));
    t.assert.strictEqual(unfiltered.length, 3);
    for (const hidden of hiddenAudit) t.assert.ok(!unfiltered.some(event => event.id === hidden));
    t.assert.strictEqual(await countAuditEvents(db, { siteId: f.site.id, entityType: 'certification' }, users.owner), 3);
    t.assert.strictEqual(await countAuditEvents(db, { siteId: f.site.id }, users.owner), 3);
    for (const hiddenId of [liveId, deletedId, orphanId]) {
      t.assert.deepStrictEqual(await listAuditEvents(db, {
        siteId: f.site.id, entityType: 'certification', entityId: hiddenId,
      }, users.owner), []);
      t.assert.strictEqual(await countAuditEvents(db, {
        siteId: f.site.id, entityType: 'certification', entityId: hiddenId,
      }, users.owner), 0);
    }

    const page = await listAuditEvents(db, { siteId: f.site.id, limit: 2, offset: 1 }, users.owner);
    t.assert.deepStrictEqual(page.map(event => event.id), unfiltered.slice(1, 3).map(event => event.id));
    t.assert.deepStrictEqual(await listAuditEvents(db, { siteId: f.site.id, offset: 3 }, users.owner), []);

    for (const cookie of [cookies.owner, cookies.verifier]) {
      const panel = await api(`/api/audit-events?site_id=${f.site.id}&entity_type=certification&limit=20`, { cookie });
      t.assert.strictEqual(panel.status, 200);
      t.assert.strictEqual(panel.headers['x-total-count'], '3');
      t.assert.deepStrictEqual(new Set(panel.body.map(event => event.id)),
        new Set(visibleAudit.map(event => event.id)));
      const site = await api(`/api/audit-events?site_id=${f.site.id}&limit=2&offset=1`, { cookie });
      t.assert.strictEqual(site.status, 200);
      t.assert.strictEqual(site.headers['x-total-count'], '3');
      t.assert.deepStrictEqual(site.body.map(event => event.id), unfiltered.slice(1, 3).map(event => event.id));
      const legacyById = await api(`/api/audit-events?site_id=${f.site.id}&entity_type=certification&entity_id=${deletedId}`, { cookie });
      t.assert.strictEqual(legacyById.status, 200);
      t.assert.strictEqual(legacyById.headers['x-total-count'], '0');
      t.assert.deepStrictEqual(legacyById.body, []);
    }
    for (const cookie of [cookies.editor, cookies.viewer]) {
      t.assert.strictEqual((await api(`/api/audit-events?site_id=${f.site.id}`, { cookie })).status, 403);
    }

    const storedAfter = await db.all(`SELECT id, site_id, entity_type, entity_id, action, at, actor, changes
      FROM audit_events WHERE site_id = ? ORDER BY id`, f.site.id);
    t.assert.deepStrictEqual(storedAfter, storedBefore);
    t.assert.strictEqual(storedAfter.length, hiddenAudit.length + 3);
    for (const hidden of hiddenAudit) t.assert.ok(storedAfter.some(row => row.id === hidden));
    const legacyRowsAfter = await db.all(`SELECT id, category, name, deleted_at FROM employee_certifications
      WHERE id IN (?, ?) ORDER BY id`, liveId, deletedId);
    t.assert.deepStrictEqual(legacyRowsAfter, legacyRowsBefore);
    t.assert.ok(legacyRowsAfter.every(row => row.category === 'medical'));
  });
});
