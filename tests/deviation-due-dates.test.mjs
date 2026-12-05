import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { createSite, updateSite } from '../server/repository.mjs';
import { createDeviation, extendDeviationDueDate, listDeviationDueHistory, deviationAging,
  resolveDeviationDueDate, currentDueDay } from '../server/deviations-due.mjs';
import { importDeviations, transitionDeviation, getDeviation } from '../server/deviations.mjs';
import { calendarDateFormatter } from '../server/operational-day.mjs';
import { createServer } from '../server/http.mjs';
import { deviationsDatabase, deviationsSource } from './helpers/deviations.mjs';
import { authFixture, requestListener } from './helpers/auth.mjs';

const DAY_MS = 86_400_000;
const addDays = (day, days) => {
  const date = new Date(`${day}T12:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
};

async function siteWithMembers(db, auth, options = {}) {
  const site = await createSite(db, {
    code: randomUUID(), name: 'Synthetic due date site', time_zone: 'Europe/Rome', ...options,
  });
  for (const [role, user] of Object.entries(auth.users)) {
    await db.run('INSERT INTO site_members (site_id, user_id, role) VALUES (?, ?, ?)', site.id, user.id, role);
  }
  return site;
}

const dueOf = async (db, id, timeZone = 'Europe/Rome') =>
  currentDueDay((await db.get('SELECT due_date FROM deviations WHERE id = ?', id)).due_date, timeZone);

for (const driver of ['sqlite', 'pg']) test(`Deviation due dates ${driver}: creation defaults, extensions and history`, async t => {
  const db = await deviationsDatabase(t, driver), auth = await authFixture(db);

  await t.test('creation uses the site setting when no date is supplied and an explicit date wins', async t => {
    const site = await siteWithMembers(db, auth, { deviation_due_days: 7 });
    const today = calendarDateFormatter('Europe/Rome')(new Date());
    const created = await createDeviation(db, { site_id: site.id, title: 'Synthetic default deadline' }, auth.users.editor);
    t.assert.strictEqual(created.due_day, addDays(today, 7));
    t.assert.strictEqual(await dueOf(db, created.id), addDays(today, 7));

    const explicit = await createDeviation(db, {
      site_id: site.id, title: 'Synthetic explicit deadline', due_date: '2026-07-10',
    }, auth.users.editor);
    t.assert.strictEqual(explicit.due_day, '2026-07-10');
    t.assert.strictEqual(await dueOf(db, explicit.id), '2026-07-10');

    const sameDay = await siteWithMembers(db, auth, { deviation_due_days: 0 });
    const zero = await createDeviation(db, { site_id: sameDay.id, title: 'Synthetic same-day deadline' }, auth.users.editor);
    t.assert.strictEqual(zero.due_day, today);
    t.assert.strictEqual(await dueOf(db, zero.id), today);

    t.assert.strictEqual(await resolveDeviationDueDate(db, site.id, '2026-08-01', {
      now: new Date('2026-03-28T23:30:00.000Z'),
    }), '2026-08-01');
    // At 2026-03-28T23:30Z the Rome calendar is already 29 March; seven calendar
    // days later is 5 April, even though a DST change makes those days shorter.
    t.assert.strictEqual(await resolveDeviationDueDate(db, site.id, undefined, {
      now: new Date('2026-03-28T23:30:00.000Z'),
    }), '2026-04-05');
    t.assert.strictEqual(await resolveDeviationDueDate(db, site.id, undefined, {
      now: new Date('2026-10-24T22:30:00.000Z'),
    }), '2026-11-01');
  });

  await t.test('the site lead time is validated and defaults to the migration reference', async t => {
    const site = await siteWithMembers(db, auth);
    t.assert.strictEqual((await db.get('SELECT deviation_due_days FROM sites WHERE id = ?', site.id)).deviation_due_days, 7);
    for (const value of [-1, 366, 1.5, '7', null]) {
      await t.assert.rejects(() => updateSite(db, site.id, { deviation_due_days: value }, auth.users.owner),
        { status: 400, code: 'VALIDATION_ERROR' });
    }
    const updated = await updateSite(db, site.id, { deviation_due_days: 0 }, auth.users.owner);
    t.assert.strictEqual(updated.deviation_due_days, 0);
    t.assert.strictEqual((await updateSite(db, site.id, { deviation_due_days: 365 }, auth.users.owner)).deviation_due_days, 365);
  });

  await t.test('an authorised extension records reason, author and instant and preserves the original date', async t => {
    const site = await siteWithMembers(db, auth);
    const created = await createDeviation(db, {
      site_id: site.id, title: 'Synthetic extension', due_date: '2026-07-10',
    }, auth.users.editor);
    const first = await extendDeviationDueDate(db, created.id, {
      due_date: '2026-07-20', reason: '  Synthetic supplier delay  ',
    }, auth.users.editor);
    t.assert.strictEqual(first.authorised, true);
    t.assert.strictEqual(first.from_date, '2026-07-10');
    t.assert.strictEqual(first.to_date, '2026-07-20');
    t.assert.strictEqual(first.reason, 'Synthetic supplier delay');
    t.assert.strictEqual(first.author_id, auth.users.editor.id);
    t.assert.strictEqual(first.author_name, 'Example editor');
    t.assert.ok(Number.isFinite(Date.parse(first.at)));
    t.assert.strictEqual(await dueOf(db, created.id), '2026-07-20');

    const history = await listDeviationDueHistory(db, created.id, auth.users.viewer);
    t.assert.strictEqual(history.original_due_date, '2026-07-10');
    t.assert.strictEqual(history.current_due_date, '2026-07-20');
    t.assert.deepStrictEqual(history.history.map(row => [row.from_date, row.to_date, row.reason, row.author_name, row.authorised]),
      [['2026-07-10', '2026-07-20', 'Synthetic supplier delay', 'Example editor', true]]);

    await extendDeviationDueDate(db, created.id, { due_date: '2026-07-30', reason: 'Synthetic second extension' }, auth.users.owner);
    const after = await listDeviationDueHistory(db, created.id, auth.users.viewer);
    t.assert.strictEqual(after.original_due_date, '2026-07-10');
    t.assert.strictEqual(after.current_due_date, '2026-07-30');
    t.assert.deepStrictEqual(after.history.map(row => row.to_date), ['2026-07-20', '2026-07-30']);
    t.assert.strictEqual(await dueOf(db, created.id), '2026-07-30');
  });

  await t.test('an extension without a reason is refused and never moves the deadline', async t => {
    const site = await siteWithMembers(db, auth);
    const created = await createDeviation(db, {
      site_id: site.id, title: 'Synthetic missing reason', due_date: '2026-07-10',
    }, auth.users.editor);
    for (const reason of [undefined, null, '', '   ']) {
      await t.assert.rejects(() => extendDeviationDueDate(db, created.id, { due_date: '2026-07-20', reason }, auth.users.editor),
        { status: 400, code: 'VALIDATION_ERROR' });
    }
    t.assert.strictEqual(await dueOf(db, created.id), '2026-07-10');
    t.assert.strictEqual((await listDeviationDueHistory(db, created.id, auth.users.viewer)).history.length, 0);
  });

  await t.test('invalid calendar-shaped dates are rejected as validation errors', async t => {
    const site = await siteWithMembers(db, auth);
    for (const due_date of ['2026-13-01', '2026-01-32', '2026-02-30']) {
      await t.assert.rejects(() => createDeviation(db, {
        site_id: site.id, title: 'Synthetic invalid date', due_date,
      }, auth.users.editor), { status: 400, code: 'VALIDATION_ERROR' });
    }
  });

  await t.test('a site time-zone change does not move an explicit calendar due date', async t => {
    const site = await siteWithMembers(db, auth, { time_zone: 'Asia/Tokyo' });
    const created = await createDeviation(db, {
      site_id: site.id, title: 'Synthetic zone change', due_date: '2026-07-10',
    }, auth.users.editor);
    await updateSite(db, site.id, { time_zone: 'America/New_York' }, auth.users.owner);
    const history = await listDeviationDueHistory(db, created.id, auth.users.viewer);
    t.assert.strictEqual(history.original_due_date, '2026-07-10');
    t.assert.strictEqual(history.current_due_date, '2026-07-10');
    t.assert.strictEqual(await deviationAging(db, { siteId: site.id, id: created.id,
      now: new Date('2026-07-11T12:00:00.000Z') }, auth.users.viewer), 1);
  });

  await t.test('an informal commitment is distinguishable and does not become the authorised deadline', async t => {
    const site = await siteWithMembers(db, auth);
    const created = await createDeviation(db, {
      site_id: site.id, title: 'Synthetic informal promise', due_date: '2026-07-10',
    }, auth.users.editor);
    const promise = await extendDeviationDueDate(db, created.id, {
      due_date: '2026-07-20', reason: 'Synthetic verbal promise',
    }, auth.users.viewer);
    t.assert.strictEqual(promise.authorised, false);
    t.assert.strictEqual(promise.current_due_date, '2026-07-10');
    t.assert.strictEqual(await dueOf(db, created.id), '2026-07-10');
    const history = await listDeviationDueHistory(db, created.id, auth.users.viewer);
    t.assert.strictEqual(history.original_due_date, '2026-07-10');
    t.assert.strictEqual(history.current_due_date, '2026-07-10');
    t.assert.deepStrictEqual(history.history.map(row => [row.to_date, row.authorised]),
      [['2026-07-20', false]]);
  });

  await t.test('history is ordered and append-only', async t => {
    const site = await siteWithMembers(db, auth);
    const created = await createDeviation(db, {
      site_id: site.id, title: 'Synthetic immutable ledger', due_date: '2026-07-10',
    }, auth.users.editor);
    await db.run(`INSERT INTO deviation_due_history
      (id, site_id, deviation_id, from_date, to_date, reason, author_id, at, authorised)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, CASE WHEN ? = 1 THEN TRUE ELSE FALSE END)`,
    randomUUID(), site.id, created.id, '2026-07-10', '2026-07-12', 'Synthetic later', auth.users.editor.id,
    '2026-07-02T08:00:00.000Z', 1);
    await db.run(`INSERT INTO deviation_due_history
      (id, site_id, deviation_id, from_date, to_date, reason, author_id, at, authorised)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, CASE WHEN ? = 1 THEN TRUE ELSE FALSE END)`,
    randomUUID(), site.id, created.id, '2026-07-12', '2026-07-14', 'Synthetic earlier', auth.users.editor.id,
    '2026-07-01T08:00:00.000Z', 1);
    const history = await listDeviationDueHistory(db, created.id, auth.users.viewer);
    t.assert.deepStrictEqual(history.history.map(row => row.reason), ['Synthetic earlier', 'Synthetic later']);
    await t.assert.rejects(() => db.run("UPDATE deviation_due_history SET reason = 'rewritten'"), /append.only/i);
    await t.assert.rejects(() => db.run('DELETE FROM deviation_due_history'), /append.only/i);
  });

  await t.test('declaring work complete and formal closure are distinct dates', async t => {
    const site = await siteWithMembers(db, auth);
    const created = await createDeviation(db, {
      site_id: site.id, title: 'Synthetic declaration and closure', due_date: '2026-07-10',
    }, auth.users.editor);
    await transitionDeviation(db, created.id, { to: 'in_progress' }, auth.users.editor);
    await transitionDeviation(db, created.id, { to: 'work_completed', note: 'Synthetic work declared' }, auth.users.editor);

    const declared = await db.get(`SELECT CAST(declared_completed_date AS TEXT) AS declared,
      CAST(internal_closed_date AS TEXT) AS closed FROM deviations WHERE id = ?`, created.id);
    const declarationEvent = await db.get("SELECT at FROM deviation_events WHERE deviation_id = ? AND action = 'declare'", created.id);
    t.assert.strictEqual(declared.declared, calendarDateFormatter('Europe/Rome')(new Date(declarationEvent.at)));
    t.assert.strictEqual(declared.closed, null);

    await transitionDeviation(db, created.id, { to: 'closed', note: 'Synthetic independent verification' }, auth.users.verifier);
    const closed = await db.get(`SELECT CAST(declared_completed_date AS TEXT) AS declared,
      CAST(internal_closed_date AS TEXT) AS closed FROM deviations WHERE id = ?`, created.id);
    t.assert.strictEqual(closed.declared, declared.declared);
    t.assert.ok(closed.closed);
    t.assert.notStrictEqual(closed.closed, null);
  });

  await t.test('aging uses the site calendar and does not shift on DST or calendar edges', async t => {
    const site = await siteWithMembers(db, auth);
    const create = due => createDeviation(db, {
      site_id: site.id, title: 'Synthetic aging', due_date: due,
    }, auth.users.editor);
    const spring = await create('2026-03-28');
    // 2026-03-28T23:30Z is already 29 March in Rome; the previous calendar day
    // is one day overdue even though only 23.5 hours separate the instants.
    t.assert.strictEqual(await deviationAging(db, { siteId: site.id, id: spring.id,
      now: new Date('2026-03-28T23:30:00.000Z') }, auth.users.viewer), 1);
    const today = await create('2026-03-29');
    t.assert.strictEqual(await deviationAging(db, { siteId: site.id, id: today.id,
      now: new Date('2026-03-29T12:00:00.000Z') }, auth.users.viewer), 0);
    const future = await create('2026-03-30');
    t.assert.strictEqual(await deviationAging(db, { siteId: site.id, id: future.id,
      now: new Date('2026-03-29T12:00:00.000Z') }, auth.users.viewer), 0);
    const yearEnd = await create('2026-12-31');
    t.assert.strictEqual(await deviationAging(db, { siteId: site.id, id: yearEnd.id,
      now: new Date('2027-01-01T12:00:00.000Z') }, auth.users.viewer), 1);
    const leap = await create('2028-02-29');
    t.assert.strictEqual(await deviationAging(db, { siteId: site.id, id: leap.id,
      now: new Date('2028-03-01T12:00:00.000Z') }, auth.users.viewer), 1);
  });

  await t.test('a later import cannot overwrite an internally extended deadline', async t => {
    const site = await siteWithMembers(db, auth);
    const source = await deviationsSource(db, site, [{
      deviation_no: 'DUE-IMPORT', title: 'Synthetic imported due date', source_status: 'open',
      due_date: '2026-07-15 16:30:00',
    }]);
    await importDeviations(db, site.id, auth.users.owner);
    const row = (await db.get('SELECT id FROM deviations WHERE site_id = ? AND deviation_no = ?', site.id, 'DUE-IMPORT')).id;
    const original = await dueOf(db, row);
    await extendDeviationDueDate(db, row, { due_date: '2026-07-20', reason: 'Synthetic internal extension' }, auth.users.editor);
    const next = await deviationsSource(db, site, [{
      source_uuid: source.rows[0].source_uuid, deviation_no: 'DUE-IMPORT', title: 'Synthetic imported due date',
      source_status: 'open', due_date: '2026-08-15 16:30:00',
    }], { scopeId: source.scopeId });
    t.assert.ok(next.runId);
    await importDeviations(db, site.id, auth.users.owner);
    t.assert.strictEqual(await dueOf(db, row), '2026-07-20');
    t.assert.notStrictEqual(original, '2026-07-20');
    t.assert.strictEqual((await getDeviation(db, row)).imported_status, 'open');
  });

  await t.test('the HTTP surface creates, reads, extends and ages a deviation', async t => {
    const site = await siteWithMembers(db, auth);
    const request = requestListener(createServer(db));
    const created = await request('/api/deviations', {
      method: 'POST', cookie: auth.cookies.editor,
      body: { site_id: site.id, title: 'Synthetic HTTP deadline', due_date: '2026-07-10' },
    });
    t.assert.strictEqual(created.status, 201);
    const id = created.body.id;

    const read = await request(`/api/deviations/${id}/due-date`, { cookie: auth.cookies.viewer });
    t.assert.strictEqual(read.status, 200);
    t.assert.strictEqual(read.body.current_due_date, '2026-07-10');

    const extended = await request(`/api/deviations/${id}/due-date/extensions`, {
      method: 'POST', cookie: auth.cookies.viewer,
      body: { due_date: '2026-07-20', reason: 'Synthetic HTTP promise' },
    });
    t.assert.strictEqual(extended.status, 200);
    t.assert.strictEqual(extended.body.authorised, false);

    const aged = await request(`/api/deviations/${id}/aging?site_id=${site.id}`, { cookie: auth.cookies.viewer });
    t.assert.strictEqual(aged.status, 200);
    t.assert.strictEqual(typeof aged.body.days_overdue, 'number');
  });
});
