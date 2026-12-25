import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';

import { createServer } from '../server/http.mjs';
import { createLoginLimiter, hashPassword, login } from '../server/auth.mjs';
import { migrate } from '../server/migrations/index.mjs';
import { createSite } from '../server/repository.mjs';
import { translatePlaceholders } from '../server/storage/pg.mjs';
import {
  commitmentDeadline, getWeekPpc, planningWeekStart, publishWeek, takeCommitment,
} from '../server/weekly-commitments.mjs';
import { authFixture, requestListener } from './helpers/auth.mjs';
import { isPg, openSqliteTestDb, openTestDb } from './helpers/db.mjs';

// A fixed past week: the deadline is behind the real clock, so "missed" is
// admissible and the week is beyond its provisional phase. 2026-01-05 is a
// Monday and 2026-01-08 the promised Thursday.
const WEEK = '2026-01-05';
const PROMISED = '2026-01-08';
const CONFIRMED = '2026-01-07T10:00:00.000Z';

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

function checked(t, response, status, code) {
  t.assert.equal(response.status, status, JSON.stringify(response.body));
  if (code) t.assert.equal(response.body.code, code);
  return response.body;
}

for (const driver of ['sqlite', 'pg']) {
  test(`weekly commitments and PPC ${driver === 'pg' && !isPg ? 'PGlite' : driver}`, async t => {
    const db = await database(t, driver);
    const server = createServer(db);
    t.after(() => server.close());
    const request = requestListener(server);
    // One set of accounts for the whole run: the site fixtures below only add
    // memberships, so the same cookies act on every synthetic site.
    const auth = await authFixture(db);
    // A separate account that is a member of no site here: it must never read
    // or write another site's commitments.
    const outsider = { id: randomUUID(), email: `outsider-${randomUUID()}@example.invalid`, name: 'Synthetic outsider' };
    await db.run(`INSERT INTO users (id, email, name, password_hash, password_algo, created_at)
      VALUES (?, ?, ?, ?, 'scrypt', ?)`, outsider.id, outsider.email, outsider.name,
    await hashPassword('Synthetic-test-password!'), new Date().toISOString());
    const outsiderLogin = await login(db, { email: outsider.email, password: 'Synthetic-test-password!' },
      { limiter: createLoginLimiter() });
    const outsiderCookie = `sa_session=${outsiderLogin.token}`;

    // A site with the four fixture members, plus a task of that site. Each
    // scenario builds its own site so its PPC cannot inherit another's rows.
    const fixture = async (label = 'weekly', calendar = {}) => {
      const site = await createSite(db, {
        code: `WC-${randomUUID().slice(0, 8)}`, name: `Synthetic ${label} site`, ...calendar,
      });
      for (const role of ['owner', 'editor', 'verifier', 'viewer']) {
        await db.run('INSERT INTO site_members (site_id, user_id, role) VALUES (?, ?, ?)',
          site.id, auth.users[role].id, role);
      }
      const { users, cookies } = auth;
      const taskRows = [];
      const task = async (siteId = site.id, company = null, suffix = '') => {
        const id = randomUUID();
        await db.run(`INSERT INTO tasks (id, site_id, title, executor, verifier, status, created_at, company)
          VALUES (?, ?, ?, 'Example executor', 'Example verifier', 'todo', ?, ?)`,
        id, siteId, `Synthetic commitment task ${label}${suffix}`, new Date().toISOString(), company);
        taskRows.push(id);
        return id;
      };
      const base = `/api/sites/${site.id}/commitments`;
      const send = (path, { method = 'GET', body, cookie = cookies.owner, headers } = {}) =>
        request(`${base}${path}`, { method, body, cookie, headers });
      return { site, users, cookies, task, send };
    };

    const propose = (f, taskId, extra = {}, cookie = f.cookies.editor) => f.send('', {
      method: 'POST', cookie,
      body: { task_id: taskId, result: 'Synthetic result delivered', criterion: 'Observable criterion met', ...extra },
    });
    const take = (f, id, extra = {}, cookie = f.cookies.editor, headers) => f.send(`/${id}/take`, {
      method: 'POST', cookie,
      headers,
      body: {
        promised_day: PROMISED, confirmation_form: 'structured_confirmation',
        responsible_kind: 'crew', responsible_name: 'Example crew',
        // The fixed past week is the planning horizon of these fixtures: the
        // promised day falls in it, so the taking stays admissible.
        week_start: WEEK, ...extra,
      },
    });
    const outcome = (f, id, body, cookie = f.cookies.verifier, headers) =>
      f.send(`/${id}/outcome`, { method: 'POST', cookie, body, headers });
    const takeRaw = (f, id, body, cookie = f.cookies.editor) => f.send(`/${id}/take`, { method: 'POST', cookie, body });
    const publish = (f, week = WEEK, cookie = f.cookies.owner) => f.send(`/weeks/${week}/publish`, {
      method: 'POST', cookie, body: {},
    });
    const ppc = (f, week = WEEK, cookie = f.cookies.viewer) => f.send(`/weeks/${week}/ppc`, { cookie });
    const taken = async (f, extra = {}) => {
      const created = checked(t, await propose(f, await f.task()), 201);
      return checked(t, await take(f, created.id, extra), 200);
    };

    await t.test('deadline is the opening cutoff of the following operational day', () => {
      t.assert.strictEqual(commitmentDeadline('2026-01-08', { timeZone: 'Europe/Rome', cutoff: '06:00' }),
        '2026-01-09T05:00:00.000Z');
      // The London calendar keeps its own deadline, one hour behind Rome in winter.
      t.assert.strictEqual(commitmentDeadline('2026-01-08', { timeZone: 'Europe/London', cutoff: '06:00' }),
        '2026-01-09T06:00:00.000Z');
    });

    await t.test('zero commitments: not applicable 0/0, never a false 100%', async () => {
      const f = await fixture('empty');
      const snapshot = checked(t, await publish(f), 201);
      t.assert.strictEqual(snapshot.item_count, 0);
      const result = checked(t, await ppc(f), 200);
      t.assert.strictEqual(result.published, true);
      t.assert.strictEqual(result.applicable, false);
      t.assert.strictEqual(result.numerator, 0);
      t.assert.strictEqual(result.denominator, 0);
      t.assert.strictEqual(result.percentage, null);
      t.assert.strictEqual(result.status, 'not_applicable');
    });

    await t.test('a commitment added after publication is counted apart', async () => {
      const f = await fixture('added');
      const inCohort = await taken(f);
      checked(t, await publish(f), 201);
      const late = await taken(f);
      t.assert.strictEqual(late.status, 'preso');
      checked(t, await outcome(f, inCohort.id, {
        outcome: 'mantenuto', confirmed_by_id: f.users.owner.id, confirmed_at: CONFIRMED,
        confirmation_form: 'structured_confirmation', confirmation_source: 'Synthetic site diary',
      }), 200);
      const result = checked(t, await ppc(f), 200);
      t.assert.strictEqual(result.denominator, 1);
      t.assert.strictEqual(result.added_after_publication.total, 1);
      t.assert.strictEqual(result.added_after_publication.open, 1);
    });

    await t.test('withdrawn before publication is excluded; cancelled after publication stays at zero', async () => {
      const f = await fixture('withdrawn');
      // Withdrawn proposal: never part of the cohort.
      const withdrawn = checked(t, await propose(f, await f.task()), 201);
      checked(t, await outcome(f, withdrawn.id, {
        outcome: 'annullato', reason_code: 'other', reason: 'Proposal superseded',
      }, f.cookies.editor), 200);
      const keptInCohort = await taken(f);
      checked(t, await publish(f), 201);
      // Cancelled after publication: the original stays in the denominator.
      checked(t, await outcome(f, keptInCohort.id, {
        outcome: 'annullato', reason_code: 'priority_change', reason: 'Crew moved to another front',
      },
        f.cookies.owner), 200);
      const result = checked(t, await ppc(f), 200);
      t.assert.strictEqual(result.denominator, 1);
      t.assert.strictEqual(result.numerator, 0);
      t.assert.deepStrictEqual(result.cancellations, [{ reason: 'priority_change', count: 1 }]);
      t.assert.strictEqual(result.open_outcomes, 0);
    });

    await t.test('only an admissible, attributed and timely confirmation is kept', async () => {
      const f = await fixture('confirmation');
      const commitment = await taken(f);
      checked(t, await publish(f), 201);

      // Foreign proof: a user who is not a member of this site.
      const foreign = randomUUID();
      await db.run(`INSERT INTO users (id, email, name, password_hash, password_algo, created_at)
        VALUES (?, ?, 'Synthetic foreign', 'x', 'scrypt', ?)`, foreign, `foreign-${randomUUID()}@example.invalid`, new Date().toISOString());
      checked(t, await outcome(f, commitment.id, {
        outcome: 'mantenuto', confirmed_by_id: foreign, confirmed_at: CONFIRMED,
        confirmation_form: 'structured_confirmation', confirmation_source: 'Synthetic source',
      }), 409, 'CONFIRMATION_NOT_ADMISSIBLE');

      // Work finished after the excluded cutoff is worth zero even if verified later.
      checked(t, await outcome(f, commitment.id, {
        outcome: 'mantenuto', confirmed_by_id: f.users.owner.id, confirmed_at: '2026-01-09T05:00:00.000Z',
        confirmation_form: 'structured_confirmation', confirmation_source: 'Synthetic site diary',
      }), 409, 'CONFIRMATION_LATE');

      // The verifier cannot declare execution themselves.
      checked(t, await outcome(f, commitment.id, {
        outcome: 'mantenuto', confirmed_by_id: f.users.verifier.id, confirmed_at: CONFIRMED,
        confirmation_form: 'structured_confirmation',
      }), 409, 'CONFIRMATION_NOT_ADMISSIBLE');

      const kept = checked(t, await outcome(f, commitment.id, {
        outcome: 'mantenuto', confirmed_by_id: f.users.owner.id, confirmed_at: CONFIRMED,
        confirmation_form: 'structured_confirmation', confirmation_source: 'Synthetic site diary',
      }), 200);
      t.assert.strictEqual(kept.status, 'mantenuto');
      t.assert.strictEqual(kept.confirmation_admissible, true);
      t.assert.strictEqual(kept.deadline_at, '2026-01-09T05:00:00.000Z');

      const result = checked(t, await ppc(f), 200);
      t.assert.strictEqual(result.numerator, 1);
      t.assert.strictEqual(result.denominator, 1);
      t.assert.strictEqual(result.percentage, 100);
    });

    await t.test('who took the promise cannot close it, and a completion cannot be in the future', async () => {
      const f = await fixture('closure-rules');
      await publish(f);

      // The verifier takes the promise itself, then tries to close it naming someone else.
      const created = checked(t, await propose(f, await f.task()), 201);
      const ownPromise = checked(t, await take(f, created.id, {}, f.cookies.verifier), 200);
      checked(t, await outcome(f, ownPromise.id, {
        outcome: 'mantenuto', confirmed_by_id: f.users.owner.id, confirmed_at: CONFIRMED,
        confirmation_form: 'structured_confirmation',
      }, f.cookies.verifier), 409, 'CONFIRMATION_NOT_ADMISSIBLE');

      // A timestamp in the future is refused before the late check, so the reason is honest.
      const other = await taken(f);
      checked(t, await outcome(f, other.id, {
        outcome: 'mantenuto', confirmed_by_id: f.users.owner.id, confirmed_at: '2030-01-01T00:00:00.000Z',
        confirmation_form: 'structured_confirmation', confirmation_source: 'Synthetic site diary',
      }), 409, 'CONFIRMATION_IN_FUTURE');
    });

    await t.test('changing the site calendar after publication does not move a published deadline', async () => {
      const f = await fixture('frozen-calendar');
      const commitment = await taken(f);
      checked(t, await publish(f), 201);

      const siteBefore = await db.get('SELECT time_zone, day_cutoff_time FROM sites WHERE id = ?', f.site.id);

      // The operator moves the site to another time zone with a different cutoff.
      await db.run('UPDATE sites SET time_zone = ?, day_cutoff_time = ? WHERE id = ?',
        'Pacific/Auckland', '23:00', f.site.id);

      const stored = await db.get(
        'SELECT promised_time_zone, promised_day_cutoff FROM weekly_commitments WHERE id = ?', commitment.id);
      t.assert.strictEqual(stored.promised_time_zone, siteBefore.time_zone,
        'the promise keeps the calendar in force when it was taken');
      t.assert.strictEqual(stored.promised_day_cutoff, siteBefore.day_cutoff_time);
    });

    await t.test('taking inherits the operational owner named by the proposal', async () => {
      const f = await fixture('responsible');
      const taskId = await f.task(f.site.id, 'Task company');
      const created = checked(t, await propose(f, taskId, {
        responsible_kind: 'crew', responsible_name: 'Proposal crew',
      }), 201);
      const row = checked(t, await takeRaw(f, created.id, {
        promised_day: PROMISED, confirmation_form: 'structured_confirmation', week_start: WEEK,
      }), 200);
      // The task's company must not replace the owner already fixed by the proposal.
      t.assert.strictEqual(row.responsible_kind, 'crew');
      t.assert.strictEqual(row.responsible_name, 'Proposal crew');
    });

    await t.test('a promise cancelled before publication is not an addition', async () => {
      const f = await fixture('precancel');
      const early = await taken(f);
      checked(t, await outcome(f, early.id, {
        outcome: 'annullato', reason_code: 'priority_change', reason: 'Replanned before publication',
      }, f.cookies.verifier), 200);
      checked(t, await publish(f), 201);
      let result = checked(t, await ppc(f), 200);
      t.assert.strictEqual(result.denominator, 0);
      t.assert.strictEqual(result.added_after_publication.total, 0,
        'a promise that never entered the plan was not added after publication');

      await taken(f);
      result = checked(t, await ppc(f), 200);
      t.assert.strictEqual(result.added_after_publication.total, 1);
    });

    await t.test('an editor cannot cancel a taken promise; the verifier can', async () => {
      const f = await fixture('cancel-role');
      const commitment = await taken(f);
      checked(t, await outcome(f, commitment.id, {
        outcome: 'annullato', reason_code: 'priority_change', reason: 'Editor decision',
      }, f.cookies.editor), 403, 'FORBIDDEN');
      const cancelled = checked(t, await outcome(f, commitment.id, {
        outcome: 'annullato', reason_code: 'priority_change', reason: 'Verified cancellation',
      }, f.cookies.verifier), 200);
      t.assert.strictEqual(cancelled.status, 'annullato');
      t.assert.strictEqual(cancelled.status_reason_code, 'priority_change');
    });

    await t.test('an ended week with open outcomes is not consolidated', async () => {
      const f = await fixture('open-outcomes');
      const commitment = await taken(f);
      checked(t, await publish(f), 201);
      const blocked = checked(t, await ppc(f), 409, 'WEEK_OUTCOMES_OPEN');
      t.assert.match(blocked.error, /\b1\b/);
      t.assert.match(blocked.error, new RegExp(commitment.id));

      checked(t, await outcome(f, commitment.id, {
        outcome: 'mantenuto', confirmed_by_id: f.users.owner.id, confirmed_at: CONFIRMED,
        confirmation_form: 'structured_confirmation', confirmation_source: 'Synthetic site diary',
      }), 200);
      const result = checked(t, await ppc(f), 200);
      t.assert.strictEqual(result.open_outcomes, 0);
      t.assert.strictEqual(result.consolidated, true);
      t.assert.strictEqual(result.status, 'consolidated');
    });

    await t.test('confirmed_at must carry an explicit offset', async () => {
      const f = await fixture('offset');
      const commitment = await taken(f);
      checked(t, await outcome(f, commitment.id, {
        outcome: 'mantenuto', confirmed_by_id: f.users.owner.id,
        confirmed_at: '2026-01-07T10:00:00',
        confirmation_form: 'structured_confirmation', confirmation_source: 'Synthetic site diary',
      }), 400, 'VALIDATION_ERROR');
      checked(t, await outcome(f, commitment.id, {
        outcome: 'mantenuto', confirmed_by_id: f.users.owner.id, confirmed_at: CONFIRMED,
        confirmation_form: 'structured_confirmation', confirmation_source: 'Synthetic site diary',
      }), 200);
    });

    await t.test('the confirmation form cannot be rewritten at closing', async () => {
      const f = await fixture('form-lock');
      const created = checked(t, await propose(f, await f.task()), 201);
      const commitment = checked(t, await takeRaw(f, created.id, {
        promised_day: PROMISED, confirmation_form: 'attachment',
        responsible_kind: 'crew', responsible_name: 'Example crew', week_start: WEEK,
      }), 200);
      checked(t, await outcome(f, commitment.id, {
        outcome: 'mantenuto', confirmed_by_id: f.users.owner.id, confirmed_at: CONFIRMED,
        confirmation_form: 'structured_confirmation', confirmation_source: 'Synthetic site diary',
      }), 409, 'CONFIRMATION_FORM_LOCKED');
      const kept = checked(t, await outcome(f, commitment.id, {
        outcome: 'mantenuto', confirmed_by_id: f.users.owner.id, confirmed_at: CONFIRMED,
        confirmation_source: 'Synthetic site diary',
      }), 200);
      t.assert.strictEqual(kept.confirmation_form, 'attachment');
    });

    await t.test('a kept outcome needs an attributable source', async () => {
      const f = await fixture('source');
      const commitment = await taken(f);
      checked(t, await outcome(f, commitment.id, {
        outcome: 'mantenuto', confirmed_by_id: f.users.owner.id, confirmed_at: CONFIRMED,
        confirmation_form: 'structured_confirmation',
      }), 400, 'VALIDATION_ERROR');
      checked(t, await outcome(f, commitment.id, {
        outcome: 'mantenuto', confirmed_by_id: f.users.owner.id, confirmed_at: CONFIRMED,
        confirmation_form: 'structured_confirmation', confirmation_source: 'Diary entry 42',
      }), 200);
    });

    await t.test('a cutoff inside the DST gap opens at the first instant after it', async () => {
      // 2026-03-29 02:00 Europe/Rome jumps to 03:00: a 02:30 cutoff does not
      // exist, and the day opens at 03:00 local (01:00Z), not 03:30 local.
      t.assert.strictEqual(commitmentDeadline('2026-03-28', { timeZone: 'Europe/Rome', cutoff: '02:30' }),
        '2026-03-29T01:00:00.000Z');
      // The bracket must hold for any offset, not only for Europe: Auckland
      // (+12/+13) and Los Angeles (-8/-7) sit at the extremes.
      t.assert.strictEqual(commitmentDeadline('2026-09-26', { timeZone: 'Pacific/Auckland', cutoff: '02:30' }),
        '2026-09-26T14:00:00.000Z');
      t.assert.strictEqual(commitmentDeadline('2026-03-07', { timeZone: 'America/Los_Angeles', cutoff: '02:30' }),
        '2026-03-08T10:00:00.000Z');
      const f = await fixture('dst-gap', { time_zone: 'Europe/Rome', day_cutoff_time: '02:30' });
      const created = checked(t, await propose(f, await f.task()), 201);
      const commitment = checked(t, await takeRaw(f, created.id, {
        promised_day: '2026-03-28', confirmation_form: 'structured_confirmation',
        responsible_kind: 'crew', responsible_name: 'Example crew', week_start: weekOf('2026-03-28'),
      }), 200);
      // 03:15 local is after the opening of the day and cannot be kept.
      checked(t, await outcome(f, commitment.id, {
        outcome: 'mantenuto', confirmed_by_id: f.users.owner.id,
        confirmed_at: '2026-03-29T01:15:00.000Z',
        confirmation_form: 'structured_confirmation', confirmation_source: 'Synthetic site diary',
      }), 409, 'CONFIRMATION_LATE');
    });

    await t.test('a future completion is refused before the lateness check', async () => {
      const f = await fixture('future');
      // A deadline in 2099 does not make a completion in 2098 acceptable.
      const created = checked(t, await propose(f, await f.task()), 201);
      const far = checked(t, await takeRaw(f, created.id, {
        promised_day: '2099-01-08', confirmation_form: 'structured_confirmation',
        responsible_kind: 'crew', responsible_name: 'Example crew', week_start: weekOf('2099-01-08'),
      }), 200);
      checked(t, await outcome(f, far.id, {
        outcome: 'mantenuto', confirmed_by_id: f.users.owner.id,
        confirmed_at: '2098-01-01T00:00:00.000Z',
        confirmation_form: 'structured_confirmation', confirmation_source: 'Synthetic site diary',
      }), 409, 'CONFIRMATION_IN_FUTURE');

      // Future and late at once: the honest error is the future one.
      const past = await taken(f);
      checked(t, await outcome(f, past.id, {
        outcome: 'mantenuto', confirmed_by_id: f.users.owner.id,
        confirmed_at: '2098-01-01T00:00:00.000Z',
        confirmation_form: 'structured_confirmation', confirmation_source: 'Synthetic site diary',
      }), 409, 'CONFIRMATION_IN_FUTURE');
    });

    await t.test('taking captures the calendar in force at that moment', async () => {
      const f = await fixture('take-calendar', { time_zone: 'Europe/Rome', day_cutoff_time: '08:00' });
      const created = checked(t, await propose(f, await f.task()), 201);
      // The proposal was written under the 08:00 cutoff; the site changes before
      // the promise is taken, so the promise must use 06:00.
      await db.run('UPDATE sites SET day_cutoff_time = ? WHERE id = ?', '06:00', f.site.id);
      const commitment = checked(t, await take(f, created.id), 200);
      const stored = await db.get(
        'SELECT promised_day_cutoff FROM weekly_commitments WHERE id = ?', commitment.id);
      t.assert.strictEqual(stored.promised_day_cutoff, '06:00');
      // 07:00 local on the following day is 06:00Z, after the 06:00 opening.
      checked(t, await outcome(f, commitment.id, {
        outcome: 'mantenuto', confirmed_by_id: f.users.owner.id,
        confirmed_at: '2026-01-09T06:00:00.000Z',
        confirmation_form: 'structured_confirmation', confirmation_source: 'Synthetic site diary',
      }), 409, 'CONFIRMATION_LATE');
    });

    await t.test('a disposable demo task cannot take a commitment', async () => {
      const f = await fixture('demo-guard');
      const taskId = await f.task();
      await db.run(`INSERT INTO demo_seed_records (table_name, record_id) VALUES ('tasks', ?)`, taskId);
      checked(t, await propose(f, taskId), 409, 'TASK_NOT_PERSISTENT');
      // A task of the site that is not a disposable fixture still works.
      const created = checked(t, await propose(f, await f.task()), 201);
      t.assert.ok(created.id);
    });

    await t.test('taking needs a distinct verifier under the current preset', async () => {
      const f = await fixture('no-verifier');
      const created = checked(t, await propose(f, await f.task()), 201);
      const takeAsOwner = () => takeRaw(f, created.id, {
        promised_day: PROMISED, confirmation_form: 'structured_confirmation',
        responsible_kind: 'crew', responsible_name: 'Example crew', week_start: WEEK,
      }, f.cookies.owner);
      // The only owner is the taker and no verifier is a member: no
      // independent verification exists, so the promise cannot be taken.
      await db.run('DELETE FROM site_members WHERE site_id = ? AND user_id = ?', f.site.id, f.users.verifier.id);
      checked(t, await takeAsOwner(), 409, 'VERIFIER_NOT_AVAILABLE');
      // Restoring a verifier with access to the plan makes the taking valid.
      await db.run('INSERT INTO site_members (site_id, user_id, role) VALUES (?, ?, ?)',
        f.site.id, f.users.verifier.id, 'verifier');
      const taken = checked(t, await takeAsOwner(), 200);
      t.assert.strictEqual(taken.status, 'preso');
    });

    await t.test('commitment mutations replay the same idempotency key', async () => {
      const f = await fixture('idempotency');
      const key = randomUUID();
      const body = {
        task_id: await f.task(), result: 'Synthetic result delivered', criterion: 'Observable criterion met',
      };
      const create = (payload = body, idempotencyKey = key) => f.send('', {
        method: 'POST', cookie: f.cookies.editor, body: payload,
        headers: { 'idempotency-key': idempotencyKey },
      });
      const first = checked(t, await create(), 201);
      const replay = checked(t, await create(), 201);
      t.assert.strictEqual(replay.id, first.id);
      t.assert.strictEqual((await db.all('SELECT * FROM weekly_commitments WHERE site_id = ?', f.site.id)).length, 1);
      checked(t, await create({ ...body, result: 'Different result' }), 409, 'IDEMPOTENCY_KEY_REUSED');

      const commitment = checked(t, await take(f, first.id), 200);
      const closeKey = randomUUID();
      const closeBody = {
        outcome: 'mantenuto', confirmed_by_id: f.users.owner.id, confirmed_at: CONFIRMED,
        confirmation_form: 'structured_confirmation', confirmation_source: 'Synthetic site diary',
      };
      const closed = checked(t, await outcome(f, commitment.id, closeBody, f.cookies.verifier,
        { 'idempotency-key': closeKey }), 200);
      const closedReplay = checked(t, await outcome(f, commitment.id, closeBody, f.cookies.verifier,
        { 'idempotency-key': closeKey }), 200);
      t.assert.deepStrictEqual(closedReplay, closed);
      checked(t, await outcome(f, commitment.id, closeBody), 409, 'COMMITMENT_CONFLICT');
    });

    await t.test('PPC reads its outcome counts from one consistent snapshot', async () => {
      const f = await fixture('ppc-snapshot');
      const first = await taken(f);
      const second = await taken(f);
      checked(t, await publish(f), 201);

      // A verifier closes one commitment while the report is being computed:
      // the hook fires as soon as the outcome rows have been read.
      let closed = false;
      const instrumented = new Proxy(db, {
        get(target, property) {
          if (property !== 'get' && property !== 'all') return target[property];
          return async (sql, ...params) => {
            const result = await target[property](sql, ...params);
            if (!closed && /confirmation_admissible/i.test(String(sql))) {
              closed = true;
              const now = new Date().toISOString();
              await target.run(`UPDATE weekly_commitments SET
                status = 'mantenuto', confirmed_by_id = ?, confirmed_at = ?,
                confirmation_form = 'structured_confirmation', confirmation_source = 'Interleaved',
                confirmation_admissible = TRUE, closed_by_id = ?, closed_at = ?
                WHERE id = ?`, f.users.owner.id, CONFIRMED, f.users.verifier.id, now, first.id);
            }
            return result;
          };
        },
      });
      // The report reflects one instant: with one outcome still open it must
      // refuse consolidation and name it, never return a consolidated 0/1.
      await t.assert.rejects(() => getWeekPpc(instrumented, f.site.id, WEEK, f.users.viewer),
        error => error.code === 'WEEK_OUTCOMES_OPEN' && error.message.includes(second.id));
      checked(t, await outcome(f, second.id, {
        outcome: 'mantenuto', confirmed_by_id: f.users.owner.id, confirmed_at: CONFIRMED,
        confirmation_form: 'structured_confirmation', confirmation_source: 'Synthetic site diary',
      }), 200);
      const result = checked(t, await ppc(f), 200);
      t.assert.strictEqual(result.denominator, 2);
      t.assert.strictEqual(result.numerator, 2);
      t.assert.strictEqual(result.status, 'consolidated');
    });

    await t.test('publication and taking serialise on the site lock', async () => {
      const f = await fixture('site-lock');
      const commitment = checked(t, await propose(f, await f.task()), 201);
      const trace = [];
      const traced = target => new Proxy(target, {
        get(inner, property) {
          if (property === 'transaction') return fn => inner.transaction(tx => fn(traced(tx)));
          if (!['run', 'all', 'get'].includes(property)) return inner[property];
          return async (sql, ...params) => {
            const statement = String(sql);
            if (/^UPDATE sites SET id = id/.test(statement)) trace.push('lock');
            if (/FROM weekly_commitments\s+WHERE site_id = \? AND status = 'preso'/.test(statement)) trace.push('cohort');
            if (/UPDATE weekly_commitments SET\s+status = 'preso'/.test(statement)) trace.push('take-write');
            return inner[property](sql, ...params);
          };
        },
      });
      const instrumented = traced(db);
      await publishWeek(instrumented, f.site.id, WEEK, {}, f.users.owner);
      await takeCommitment(instrumented, f.site.id, commitment.id, {
        promised_day: PROMISED, confirmation_form: 'structured_confirmation',
        responsible_kind: 'crew', responsible_name: 'Example crew', week_start: WEEK,
      }, f.users.editor);
      const cohort = trace.indexOf('cohort');
      const takeWrite = trace.indexOf('take-write');
      t.assert.ok(cohort >= 0 && takeWrite >= 0, JSON.stringify(trace));
      t.assert.ok(trace.indexOf('lock') >= 0 && trace.indexOf('lock') < cohort,
        'publication takes the site lock before reading the cohort');
      const takeLock = trace.indexOf('lock', cohort + 1);
      t.assert.ok(takeLock > cohort && takeLock < takeWrite,
        'taking takes the site lock before writing the taking');
    });

    await t.test('missed needs the deadline and a catalogued cause', async () => {
      const f = await fixture('missed');
      const commitment = await taken(f);
      checked(t, await publish(f), 201);
      checked(t, await outcome(f, commitment.id, { outcome: 'mancato' }), 400, 'VALIDATION_ERROR');
      checked(t, await outcome(f, commitment.id, { outcome: 'mancato', reason_code: 'other' }), 400, 'VALIDATION_ERROR');
      const missed = checked(t, await outcome(f, commitment.id, {
        outcome: 'mancato', reason_code: 'materials', reason_note: 'Delivery slipped',
      }), 200);
      t.assert.strictEqual(missed.status, 'mancato');
      const result = checked(t, await ppc(f), 200);
      t.assert.strictEqual(result.numerator, 0);
      t.assert.strictEqual(result.denominator, 1);
      t.assert.strictEqual(result.percentage, 0);
    });

    await t.test('a task of another site cannot be promised and leaves no aggregate effect', async () => {
      const a = await fixture('isolation A');
      const b = await fixture('isolation B');
      // B's task, proposed on A: rejected, no link.
      checked(t, await propose(a, await b.task()), 404, 'TASK_NOT_FOUND');
      t.assert.strictEqual((await db.all('SELECT * FROM weekly_commitments WHERE site_id = ?', a.site.id)).length, 0);
      // An account outside A cannot read A's week.
      // No membership on A (F-22): the answer is the one for a site that does not exist.
      checked(t, await ppc(a, WEEK, outsiderCookie), 404, 'SITE_NOT_FOUND');
      const snapshot = checked(t, await publish(a), 201);
      t.assert.strictEqual(snapshot.item_count, 0);
      const result = checked(t, await ppc(a), 200);
      t.assert.strictEqual(result.denominator, 0);
      t.assert.strictEqual(result.applicable, false);
    });

    await t.test('a second publication of the same week is a conflict', async () => {
      const f = await fixture('double');
      await taken(f);
      checked(t, await publish(f), 201);
      checked(t, await publish(f), 409, 'WEEK_ALREADY_PUBLISHED');
      checked(t, await publish(f, '2026-01-05', f.cookies.editor), 409, 'WEEK_ALREADY_PUBLISHED');
    });

    await t.test('the module and the role gate the write paths', async () => {
      const f = await fixture('gates');
      const taskId = await f.task();
      checked(t, await propose(f, taskId, {}, f.cookies.viewer), 403, 'FORBIDDEN');
      // A viewer can read the week but cannot publish or close.
      checked(t, await publish(f, WEEK, f.cookies.viewer), 403, 'FORBIDDEN');
      // The editor loses the tasks module explicitly: the write is refused even
      // with the right role, and no row is written.
      await db.run(`INSERT INTO member_module_access (id, site_id, user_id, module, allowed, created_at, updated_at)
        VALUES (?, ?, ?, 'tasks', FALSE, ?, ?)`,
      randomUUID(), f.site.id, f.users.editor.id, new Date().toISOString(), new Date().toISOString());
      checked(t, await propose(f, taskId), 403, 'MODULE_FORBIDDEN');
      t.assert.strictEqual((await db.all('SELECT * FROM weekly_commitments WHERE site_id = ?', f.site.id)).length, 0);
    });

    await t.test('list and detail are read-only and gated like the week PPC', async () => {
      const a = await fixture('read gates A');
      const b = await fixture('read gates B');
      const proposal = checked(t, await propose(a, await a.task()), 201);
      // An outsider cannot read either endpoint.
      // No membership on A (F-22): the answer is the one for a site that does not exist.
      checked(t, await request(`/api/sites/${a.site.id}/commitments`, { cookie: outsiderCookie }), 404, 'SITE_NOT_FOUND');
      checked(t, await request(`/api/sites/${a.site.id}/commitments/${proposal.id}`, { cookie: outsiderCookie }), 404, 'SITE_NOT_FOUND');
      // A viewer can read the list and the detail.
      const list = checked(t, await a.send('', { cookie: a.cookies.viewer }), 200);
      t.assert.equal(Array.isArray(list), true);
      t.assert.equal(list.length, 1);
      const detail = checked(t, await a.send(`/${proposal.id}`, { cookie: a.cookies.viewer }), 200);
      t.assert.equal(detail.id, proposal.id);
      // A commitment of another site is not reachable through this site's path.
      t.assert.deepEqual(checked(t, await b.send('', { cookie: b.cookies.owner }), 200), []);
      checked(t, await b.send(`/${proposal.id}`, { cookie: b.cookies.owner }), 404, 'COMMITMENT_NOT_FOUND');
      // A non-UUID id is rejected as invalid input.
      checked(t, await a.send('/not-a-uuid', { cookie: a.cookies.owner }), 400, 'VALIDATION_ERROR');
      // The module gate applies to both reads too.
      await db.run(`INSERT INTO member_module_access (id, site_id, user_id, module, allowed, created_at, updated_at)
        VALUES (?, ?, ?, 'tasks', FALSE, ?, ?)`,
      randomUUID(), a.site.id, a.users.editor.id, new Date().toISOString(), new Date().toISOString());
      checked(t, await a.send('', { cookie: a.cookies.editor }), 403, 'MODULE_FORBIDDEN');
      checked(t, await a.send(`/${proposal.id}`, { cookie: a.cookies.editor }), 403, 'MODULE_FORBIDDEN');
    });

    await t.test('list filters by week, interval and status and keeps dayless proposals', async () => {
      const f = await fixture('read list');
      const daylessTask = await f.task(f.site.id, 'Synthetic Company');
      const promisedTask = await f.task();
      const dayless = checked(t, await propose(f, daylessTask), 201);
      const promised = checked(t, await propose(f, promisedTask), 201);
      checked(t, await take(f, promised.id), 200);
      // The week interval crosses the promised day and keeps the proposal without a day.
      const weekRows = checked(t, await f.send(`?week_start=${WEEK}`, { cookie: f.cookies.viewer }), 200);
      t.assert.deepEqual(weekRows.map(row => row.id), [promised.id, dayless.id]);
      t.assert.equal(weekRows[0].status, 'preso');
      t.assert.equal(weekRows[0].promised_day, PROMISED);
      t.assert.equal(typeof weekRows[0].deadline_at, 'string');
      t.assert.equal(weekRows[0].task_title, 'Synthetic commitment task read list');
      t.assert.equal(weekRows[0].task_status, 'todo');
      t.assert.equal(weekRows[1].status, 'proposto');
      t.assert.equal(weekRows[1].promised_day, null);
      t.assert.equal(weekRows[1].task_title, 'Synthetic commitment task read list');
      t.assert.equal(weekRows[1].task_company, 'Synthetic Company');
      t.assert.equal(weekRows[1].deadline_at, undefined);
      // An interval that excludes the promised day drops the taken promise but
      // still returns the dayless proposal.
      const interval = checked(t, await f.send('?from=2026-01-12&to=2026-01-19', { cookie: f.cookies.viewer }), 200);
      t.assert.deepEqual(interval.map(row => row.id), [dayless.id]);
      // The status filter narrows the rows.
      const takenRows = checked(t, await f.send(`?week_start=${WEEK}&status=preso`, { cookie: f.cookies.viewer }), 200);
      t.assert.deepEqual(takenRows.map(row => row.id), [promised.id]);
      const proposedRows = checked(t, await f.send(`?week_start=${WEEK}&status=proposto`, { cookie: f.cookies.viewer }), 200);
      t.assert.deepEqual(proposedRows.map(row => row.id), [dayless.id]);
      // Invalid filters are refused.
      checked(t, await f.send('?from=2026-01-05', { cookie: f.cookies.viewer }), 400, 'VALIDATION_ERROR');
      checked(t, await f.send('?week_start=2026-01-06', { cookie: f.cookies.viewer }), 400, 'VALIDATION_ERROR');
      checked(t, await f.send('?from=2026-01-12&to=2026-01-05', { cookie: f.cookies.viewer }), 400, 'VALIDATION_ERROR');
      checked(t, await f.send('?status=unknown', { cookie: f.cookies.viewer }), 400, 'VALIDATION_ERROR');
      checked(t, await f.send('?limit=0', { cookie: f.cookies.viewer }), 400, 'VALIDATION_ERROR');
      checked(t, await f.send('?limit=501', { cookie: f.cookies.viewer }), 400, 'VALIDATION_ERROR');
    });

    await t.test('detail returns the deadline and the ordered events', async () => {
      const f = await fixture('read detail');
      const taskId = await f.task(f.site.id, 'Synthetic Company');
      const created = checked(t, await propose(f, taskId), 201);
      const commitment = checked(t, await take(f, created.id), 200);
      checked(t, await publish(f), 201);
      checked(t, await outcome(f, commitment.id, {
        outcome: 'mancato', reason_code: 'materials', reason_note: 'Delivery slipped',
      }), 200);
      const detail = checked(t, await f.send(`/${commitment.id}`, { cookie: f.cookies.viewer }), 200);
      t.assert.equal(detail.id, commitment.id);
      // The detail carries the joined task fields, scoped to the site.
      t.assert.equal(detail.task_title, 'Synthetic commitment task read detail');
      t.assert.equal(detail.task_status, 'todo');
      t.assert.equal(detail.task_company, 'Synthetic Company');
      const site = await db.get('SELECT time_zone, day_cutoff_time FROM sites WHERE id = ?', f.site.id);
      t.assert.equal(detail.deadline_at, commitmentDeadline(PROMISED, {
        timeZone: site.time_zone, cutoff: site.day_cutoff_time,
      }));
      t.assert.deepEqual(detail.events.map(event => event.action), ['proposed', 'taken', 'missed']);
      const timestamps = detail.events.map(event => event.at);
      t.assert.deepEqual(timestamps, [...timestamps].sort());
      const missed = detail.events.at(-1);
      t.assert.equal(missed.from_status, 'preso');
      t.assert.equal(missed.to_status, 'mancato');
      t.assert.equal(missed.reason_code, 'materials');
      t.assert.equal(missed.reason_note, 'Delivery slipped');
      t.assert.equal(typeof missed.id, 'string');
      t.assert.equal(typeof missed.actor_id, 'string');
      t.assert.equal(typeof missed.recorded_by_id, 'string');
      t.assert.equal('site_id' in missed, false);
      t.assert.equal('commitment_id' in missed, false);
      // A missing commitment is not found, never an empty object.
      checked(t, await f.send(`/${randomUUID()}`, { cookie: f.cookies.owner }), 404, 'COMMITMENT_NOT_FOUND');
      // A dayless proposal has no deadline yet and only the proposal event.
      const other = await fixture('read detail dayless');
      const proposal = checked(t, await propose(other, await other.task()), 201);
      const proposalDetail = checked(t, await other.send(`/${proposal.id}`, { cookie: other.cookies.viewer }), 200);
      t.assert.equal(proposalDetail.deadline_at, undefined);
      t.assert.deepEqual(proposalDetail.events.map(event => event.action), ['proposed']);
    });

    await t.test('the planning week is the ISO week on the calendar of the site', () => {
      // The same instant opens Monday in Rome and is still Sunday in London.
      t.assert.strictEqual(planningWeekStart('2026-12-27T23:30:00.000Z', 'Europe/Rome'), '2026-12-28');
      t.assert.strictEqual(planningWeekStart('2026-12-27T23:30:00.000Z', 'Europe/London'), '2026-12-21');
      // ISO week 2026-W53 runs from 2026-12-28 to 2027-01-03.
      t.assert.strictEqual(planningWeekStart('2027-01-03T12:00:00.000Z', 'Europe/Rome'), '2026-12-28');
      t.assert.strictEqual(planningWeekStart('2027-01-04T00:30:00.000Z', 'Europe/Rome'), '2027-01-04');
    });

    await t.test('a promised day outside the planning week of the request is refused', async () => {
      const started = Date.now();
      const rome = await fixture('horizon rome', { time_zone: 'Europe/Rome' });
      const london = await fixture('horizon london', { time_zone: 'Europe/London' });
      const taskId = await rome.task();
      const week = planningWeekStart(new Date(), 'Europe/Rome');
      const inside = checked(t, await propose(rome, taskId, { promised_day: week }), 201);
      t.assert.equal(inside.promised_day, week);
      checked(t, await propose(rome, taskId, { promised_day: shiftDay(week, 7) }), 422, 'COMMITMENT_OUTSIDE_HORIZON');
      checked(t, await propose(rome, taskId, { promised_day: shiftDay(week, -1) }), 422, 'COMMITMENT_OUTSIDE_HORIZON');
      const londonWeek = planningWeekStart(new Date(), 'Europe/London');
      checked(t, await propose(london, await london.task(), { promised_day: londonWeek }), 201);
      checked(t, await propose(london, await london.task(), { promised_day: shiftDay(londonWeek, 7) }), 422,
        'COMMITMENT_OUTSIDE_HORIZON');
      // A declared week is the horizon, including across the turn of the year.
      checked(t, await propose(rome, taskId, { week_start: '2026-12-28', promised_day: '2027-01-03' }), 201);
      checked(t, await propose(rome, taskId, { week_start: '2026-12-28', promised_day: '2027-01-04' }), 422,
        'COMMITMENT_OUTSIDE_HORIZON');
      checked(t, await propose(rome, taskId, { week_start: '2026-12-29', promised_day: '2026-12-29' }), 400,
        'VALIDATION_ERROR');
      // The write is recorded now: the promised day never backdates the record.
      const stored = await db.get('SELECT created_at FROM weekly_commitments WHERE id = ?', inside.id);
      // A driver may return the instant as a Date (its text form drops the
      // milliseconds), so the comparison tolerates one second.
      const recorded = stored.created_at instanceof Date ? stored.created_at.getTime() : Date.parse(stored.created_at);
      t.assert.ok(recorded >= started - 1000 && recorded <= Date.now() + 1000, String(stored.created_at));
      // The timestamp range above proves the write happens now; comparing its
      // date to the planning week would fail whenever today is that Monday.
    });

    await t.test('taking obeys the same planning horizon as proposing', async () => {
      const f = await fixture('take horizon');
      const taskId = await f.task();
      // A declared week is the horizon of the taking, exactly as for a proposal.
      const created = checked(t, await propose(f, taskId), 201);
      const lastDay = shiftDay(WEEK, 6);
      const inside = checked(t, await takeRaw(f, created.id, {
        promised_day: lastDay, confirmation_form: 'structured_confirmation',
        responsible_kind: 'crew', responsible_name: 'Example crew', week_start: WEEK,
      }), 200);
      t.assert.equal(inside.promised_day, lastDay);
      t.assert.equal(inside.status, 'preso');

      // Outside that week the taking is refused and nothing is written: the
      // proposal stays proposed, with no taker, no new version and no event.
      const refused = checked(t, await propose(f, taskId), 201);
      for (const promisedDay of [shiftDay(WEEK, 7), shiftDay(WEEK, -1)]) {
        const body = {
          promised_day: promisedDay, confirmation_form: 'structured_confirmation',
          responsible_kind: 'crew', responsible_name: 'Example crew', week_start: WEEK,
        };
        checked(t, await takeRaw(f, refused.id, body), 422, 'COMMITMENT_OUTSIDE_HORIZON');
      }
      const stored = await db.get(`SELECT status, taken_by_id, taken_at, promised_day, version
        FROM weekly_commitments WHERE id = ?`, refused.id);
      t.assert.equal(stored.status, 'proposto');
      t.assert.equal(stored.taken_by_id, null);
      t.assert.equal(stored.taken_at, null);
      t.assert.equal(stored.promised_day, null);
      t.assert.equal(Number(stored.version), 1);
      const events = await db.all(`SELECT action FROM weekly_commitment_events
        WHERE commitment_id = ? ORDER BY at, id`, refused.id);
      t.assert.deepEqual(events.map(row => row.action), ['proposed']);

      // A week that is not a Monday is invalid input, refused before any write.
      checked(t, await takeRaw(f, refused.id, {
        promised_day: PROMISED, confirmation_form: 'structured_confirmation',
        responsible_kind: 'crew', responsible_name: 'Example crew', week_start: '2026-01-06',
      }), 400, 'VALIDATION_ERROR');
      const after = await db.get('SELECT status FROM weekly_commitments WHERE id = ?', refused.id);
      t.assert.equal(after.status, 'proposto');

      // Without a declared week the horizon is the local week of the site, on
      // its own calendar: Rome and London each take their own current week.
      for (const [label, timeZone] of [['rome', 'Europe/Rome'], ['london', 'Europe/London']]) {
        const local = await fixture(`take horizon ${label}`, { time_zone: timeZone });
        const week = planningWeekStart(new Date(), timeZone);
        const proposal = checked(t, await propose(local, await local.task()), 201);
        const taken = checked(t, await takeRaw(local, proposal.id, {
          promised_day: week, confirmation_form: 'structured_confirmation',
          responsible_kind: 'crew', responsible_name: 'Example crew',
        }), 200);
        t.assert.equal(taken.promised_day, week);
        const other = checked(t, await propose(local, await local.task()), 201);
        checked(t, await takeRaw(local, other.id, {
          promised_day: shiftDay(week, 7), confirmation_form: 'structured_confirmation',
          responsible_kind: 'crew', responsible_name: 'Example crew',
        }), 422, 'COMMITMENT_OUTSIDE_HORIZON');
      }

      // The proposal is unchanged by the refused takings: the same promise is
      // still takeable inside its own week.
      const retaken = checked(t, await takeRaw(f, refused.id, {
        promised_day: PROMISED, confirmation_form: 'structured_confirmation',
        responsible_kind: 'crew', responsible_name: 'Example crew', week_start: WEEK,
      }), 200);
      t.assert.equal(retaken.status, 'preso');
      t.assert.equal(retaken.promised_day, PROMISED);
    });

    await t.test('constraints are added with labels, listed and removed', async () => {
      const f = await fixture('constraints');
      const refs = await records(db, f);
      const taskId = await f.task();
      await db.run('UPDATE tasks SET wbs_id = ? WHERE id = ?', refs.wbs, taskId);
      const commitment = checked(t, await propose(f, taskId), 201);
      const add = (body, cookie) => f.send(`/${commitment.id}/constraints`, { method: 'POST', body, cookie });
      const material = checked(t, await add({
        kind: 'material', ref_kind: 'purchase_order_item', ref_id: refs.poItem, note: 'Delivery before the front opens',
      }), 201);
      t.assert.equal(material.ref_label, 'PO-001 · MAT-1 · Synthetic cable');
      t.assert.equal(material.display_label, 'PO-001 · MAT-1 · Synthetic cable');
      t.assert.equal(material.frozen, false);
      t.assert.equal(material.note, 'Delivery before the front opens');
      t.assert.equal(material.created_by, f.users.owner.id);
      const hold = checked(t, await add({ kind: 'hold', ref_kind: 'itp_point', ref_id: refs.itp, label: 'Hold on the pour' }), 201);
      t.assert.equal(hold.ref_label, 'ITP-001 · Synthetic hold');
      t.assert.equal(hold.display_label, 'Hold on the pour');
      const asset = checked(t, await add({ kind: 'resource', ref_kind: 'asset', ref_id: refs.asset }), 201);
      t.assert.equal(asset.ref_label, 'SYN-01 · Synthetic crane');
      const team = checked(t, await add({ kind: 'resource', ref_kind: 'team', ref_id: refs.team }), 201);
      t.assert.equal(team.ref_label, 'Synthetic Team');
      const access = checked(t, await add({ kind: 'access', label: 'Permit for the night shift' }), 201);
      t.assert.equal(access.ref_kind, null);
      t.assert.equal(access.display_label, 'Permit for the night shift');

      const list = checked(t, await f.send(`/${commitment.id}/constraints`, { cookie: f.cookies.viewer }), 200);
      t.assert.deepEqual(list.map(row => row.id).sort(), [material.id, hold.id, asset.id, team.id, access.id].sort());
      const detail = checked(t, await f.send(`/${commitment.id}`, { cookie: f.cookies.viewer }), 200);
      t.assert.deepEqual(detail.constraints.map(row => row.kind).sort(),
        ['access', 'hold', 'material', 'resource', 'resource']);
      t.assert.deepEqual(detail.wbs, { id: refs.wbs, code: 'WBS-01.02' });
      t.assert.deepEqual(detail.events.map(event => event.action),
        ['proposed', 'constraint_added', 'constraint_added', 'constraint_added', 'constraint_added', 'constraint_added']);
      // Reference labels are data of their source module: the viewer has no
      // logistics or quality grant, so the references are not revealed; an
      // explicit label stays visible.
      t.assert.equal(detail.constraints.find(row => row.kind === 'material').ref_label, null);
      t.assert.equal(detail.constraints.find(row => row.kind === 'material').display_label, null);
      t.assert.equal(detail.constraints.find(row => row.kind === 'hold').ref_label, null);
      t.assert.equal(detail.constraints.find(row => row.kind === 'hold').display_label, 'Hold on the pour');
      // The event trail keeps the identity and content of each constraint.
      const addedNote = JSON.parse(detail.events.find(event => event.action === 'constraint_added').reason_note);
      t.assert.equal(addedNote.constraint_id, material.id);
      const ownerDetail = checked(t, await f.send(`/${commitment.id}`, { cookie: f.cookies.owner }), 200);
      t.assert.equal(ownerDetail.constraints.find(row => row.kind === 'material').ref_label,
        'PO-001 · MAT-1 · Synthetic cable');

      const removed = checked(t, await f.send(`/${commitment.id}/constraints/${team.id}`, {
        method: 'DELETE', cookie: f.cookies.editor,
      }), 200);
      t.assert.equal(removed.removed, true);
      t.assert.equal(removed.commitment_id, commitment.id);
      const after = checked(t, await f.send(`/${commitment.id}/constraints`, { cookie: f.cookies.viewer }), 200);
      t.assert.equal(after.some(row => row.id === team.id), false);
      // Removing again is not found, never a silent success.
      checked(t, await f.send(`/${commitment.id}/constraints/${team.id}`, { method: 'DELETE', cookie: f.cookies.editor }), 404,
        'CONSTRAINT_NOT_FOUND');
      const trail = checked(t, await f.send(`/${commitment.id}`, { cookie: f.cookies.viewer }), 200);
      t.assert.equal(trail.events.at(-1).action, 'constraint_removed');
      const removedNote = JSON.parse(trail.events.at(-1).reason_note);
      t.assert.equal(removedNote.constraint_id, team.id);
      t.assert.equal(removedNote.ref_id, refs.team);
      t.assert.equal(removedNote.label, null);
      // A task without a WBS has none on the commitment.
      const other = checked(t, await propose(f, await f.task()), 201);
      const otherDetail = checked(t, await f.send(`/${other.id}`, { cookie: f.cookies.viewer }), 200);
      t.assert.equal(otherDetail.wbs, null);
      t.assert.deepEqual(otherDetail.constraints, []);
    });

    await t.test('a constraint is validated, bounded and stays inside its site', async () => {
      const a = await fixture('constraint site A');
      const b = await fixture('constraint site B');
      const mine = await records(db, a);
      const theirs = await records(db, b);
      const commitment = checked(t, await propose(a, await a.task()), 201);
      const add = (body, cookie = a.cookies.editor) => a.send(`/${commitment.id}/constraints`, { method: 'POST', body, cookie });
      const other = checked(t, await propose(b, await b.task()), 201);

      // Records of another site are not linkable, through either site's path.
      checked(t, await add({ kind: 'material', ref_kind: 'purchase_order_item', ref_id: theirs.poItem }), 404,
        'CONSTRAINT_REF_NOT_FOUND');
      checked(t, await add({ kind: 'hold', ref_kind: 'itp_point', ref_id: theirs.itp }), 404, 'CONSTRAINT_REF_NOT_FOUND');
      checked(t, await add({ kind: 'resource', ref_kind: 'asset', ref_id: theirs.asset }), 404, 'CONSTRAINT_REF_NOT_FOUND');
      checked(t, await add({ kind: 'resource', ref_kind: 'company', ref_id: theirs.company }), 404, 'CONSTRAINT_REF_NOT_FOUND');
      checked(t, await b.send(`/${other.id}/constraints`, {
        method: 'POST', body: { kind: 'material', ref_kind: 'purchase_order_item', ref_id: mine.poItem },
      }), 404, 'CONSTRAINT_REF_NOT_FOUND');
      checked(t, await a.send(`/${other.id}/constraints`, {
        method: 'POST', body: { kind: 'access', label: 'Foreign commitment' },
      }), 404, 'COMMITMENT_NOT_FOUND');

      // Each kind names only its own records.
      checked(t, await add({ kind: 'material', ref_kind: 'asset', ref_id: mine.asset }), 400, 'VALIDATION_ERROR');
      checked(t, await add({ kind: 'hold', ref_kind: 'purchase_order_item', ref_id: mine.poItem }), 400, 'VALIDATION_ERROR');
      checked(t, await add({ kind: 'access', ref_kind: 'asset', ref_id: mine.asset }), 400, 'VALIDATION_ERROR');
      checked(t, await add({ kind: 'material', label: 'Only a label' }), 400, 'VALIDATION_ERROR');
      checked(t, await add({ kind: 'hold', label: 'Only a label' }), 400, 'VALIDATION_ERROR');
      checked(t, await add({ kind: 'resource' }), 400, 'VALIDATION_ERROR');
      checked(t, await add({ kind: 'wbs', label: 'Not a kind' }), 400, 'VALIDATION_ERROR');
      checked(t, await add({ kind: 'access', label: 'Permit', ref_kind: 'asset' }), 400, 'VALIDATION_ERROR');
      checked(t, await add({ kind: 'resource', ref_kind: 'asset', ref_id: 'not-a-uuid' }), 400, 'VALIDATION_ERROR');
      checked(t, await add({ kind: 'access', label: 'x'.repeat(301) }), 400, 'VALIDATION_ERROR');
      checked(t, await add({ kind: 'access', label: 'Permit', note: 'x'.repeat(2001) }), 400, 'VALIDATION_ERROR');
      t.assert.equal((await db.all('SELECT * FROM weekly_commitment_constraints WHERE site_id = ?', a.site.id)).length, 0);

      // A duplicate adds nothing; a note of 2000 characters is still accepted.
      const first = checked(t, await add({ kind: 'access', label: 'Night permit', note: 'x'.repeat(2000) }), 201);
      checked(t, await add({ kind: 'access', label: 'NIGHT PERMIT', note: 'x'.repeat(2000) }), 409, 'CONSTRAINT_DUPLICATE');
      t.assert.equal(first.label, 'Night permit');

      // At most ten constraints per commitment.
      for (let index = 2; index <= 10; index++) {
        checked(t, await add({ kind: 'access', label: `Permit ${index}` }), 201);
      }
      checked(t, await add({ kind: 'resource', ref_kind: 'team', ref_id: mine.team }), 409, 'CONSTRAINT_LIMIT_REACHED');
      t.assert.equal((await db.all('SELECT * FROM weekly_commitment_constraints WHERE commitment_id = ?', commitment.id)).length, 10);

      // The module gates the reads and writes like the rest of the lookahead.
      checked(t, await add({ kind: 'access', label: 'Viewer' }, a.cookies.viewer), 403, 'FORBIDDEN');
      // No membership on A (F-22): the answer is the one for a site that does not exist.
      checked(t, await a.send(`/${commitment.id}/constraints`, { cookie: outsiderCookie }), 404, 'SITE_NOT_FOUND');
      checked(t, await b.send(`/${other.id}/constraints/${first.id}`, { method: 'DELETE', cookie: b.cookies.owner }), 404,
        'CONSTRAINT_NOT_FOUND');
      checked(t, await b.send(`/${commitment.id}/constraints/${first.id}`, { method: 'DELETE', cookie: b.cookies.owner }), 404,
        'CONSTRAINT_NOT_FOUND');
    });

    await t.test('publication freezes the constraints of the week', async () => {
      const f = await fixture('frozen constraints');
      const refs = await records(db, f);
      const commitment = await taken(f);
      const add = body => f.send(`/${commitment.id}/constraints`, { method: 'POST', body });
      const material = checked(t, await add({
        kind: 'material', ref_kind: 'purchase_order_item', ref_id: refs.poItem, label: 'Cable on site',
      }), 201);
      const access = checked(t, await add({ kind: 'access', label: 'Night permit' }), 201);
      // A reference-backed constraint without an explicit label: its resolved
      // label is frozen at publication.
      const assetFrozen = checked(t, await add({ kind: 'resource', ref_kind: 'asset', ref_id: refs.asset }), 201);
      const published = checked(t, await publish(f), 201);
      t.assert.equal(published.item_count, 1);
      t.assert.equal((await db.all('SELECT * FROM weekly_commitment_snapshot_constraints WHERE snapshot_id = ?',
        published.id)).length, 3);

      // What is added after the publication is visible, and removable.
      const late = checked(t, await add({ kind: 'resource', ref_kind: 'team', ref_id: refs.team }), 201);
      checked(t, await f.send(`/${commitment.id}/constraints/${late.id}`, { method: 'DELETE', cookie: f.cookies.editor }), 200);
      // What the week froze is not.
      checked(t, await f.send(`/${commitment.id}/constraints/${material.id}`, { method: 'DELETE', cookie: f.cookies.editor }), 409,
        'CONSTRAINT_FROZEN');
      checked(t, await f.send(`/${commitment.id}/constraints/${access.id}`, { method: 'DELETE', cookie: f.cookies.owner }), 409,
        'CONSTRAINT_FROZEN');

      // The snapshot is what the published week reads: the live row going away
      // does not change the frozen constraint.
      await db.run('DELETE FROM weekly_commitment_constraints WHERE id = ?', access.id);
      // Renaming the referenced record after publication cannot rewrite the
      // frozen week: the label resolved at publication is what the snapshot keeps.
      await db.run('UPDATE assets SET name = ? WHERE id = ?', 'Renamed crane', refs.asset);
      const detail = checked(t, await f.send(`/${commitment.id}`, { cookie: f.cookies.viewer }), 200);
      t.assert.deepEqual(detail.constraints.map(row => [row.kind, row.display_label, row.frozen]).sort(),
        [['access', 'Night permit', true], ['material', 'Cable on site', true],
          ['resource', 'SYN-01 · Synthetic crane', true]]);

      // The PPC still counts the frozen cohort and nothing else.
      checked(t, await outcome(f, commitment.id, { outcome: 'mancato', reason_code: 'materials', reason_note: 'Late' }), 200);
      const result = checked(t, await ppc(f), 200);
      t.assert.strictEqual(result.denominator, 1);
      t.assert.strictEqual(result.numerator, 0);
      t.assert.strictEqual(result.added_after_publication.total, 0);
    });
  });
}

function shiftDay(day, days) {
  const date = new Date(`${day}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

// The Monday of the week of a day, read on a fixed calendar so a fixture that
// promises a day outside the current week can still declare its own horizon.
function weekOf(day) {
  return planningWeekStart(`${day}T12:00:00.000Z`, 'UTC');
}

// Records a constraint may name, all of the site of the fixture.
async function records(db, f) {
  const siteId = f.site.id;
  const owner = f.users.owner.id;
  const at = new Date().toISOString();
  const po = randomUUID(), poItem = randomUUID(), item = randomUUID(), itp = randomUUID(), asset = randomUUID();
  const company = randomUUID(), team = randomUUID(), wbs = randomUUID();
  await db.run(`INSERT INTO purchase_orders (id, site_id, po_no, supplier_name, ordered_on, status, created_at, updated_at)
    VALUES (?, ?, 'PO-001', 'Synthetic supplier', '2026-01-02', 'open', ?, ?)`, po, siteId, at, at);
  await db.run(`INSERT INTO purchase_order_items
    (id, purchase_order_id, line_no, material_no, description, unit, quantity, status, created_at, updated_at)
    VALUES (?, ?, 1, 'MAT-1', 'Synthetic cable', 'm', 10, 'open', ?, ?)`, poItem, po, at, at);
  await db.run(`INSERT INTO site_progress_items (id, site_id, description, source_row, created_at)
    VALUES (?, ?, 'Synthetic activity', 1, ?)`, item, siteId, at);
  await db.run(`INSERT INTO itp_points
    (id, site_id, code, type, title, acceptance_criteria, place_id, site_progress_item_id, document_revision_id,
     status, version, created_by, created_at, updated_at)
    VALUES (?, ?, 'ITP-001', 'hold', 'Synthetic hold', 'Synthetic criterion', NULL, ?, NULL, 'ready', 1, ?, ?, ?)`,
  itp, siteId, item, owner, at, at);
  await db.run(`INSERT INTO assets (id, site_id, tag, name, category, status, serial_number, created_at, updated_at)
    VALUES (?, ?, 'SYN-01', 'Synthetic crane', 'lifting', 'planned', 'SERIAL-1', ?, ?)`, asset, siteId, at, at);
  await db.run(`INSERT INTO registry_companies (id, site_id, name, search_name, created_at, created_by)
    VALUES (?, ?, 'Synthetic Company', 'synthetic company', ?, ?)`, company, siteId, at, owner);
  await db.run(`INSERT INTO registry_teams (id, site_id, name, search_name, lead_company_id, archived_at, revision, created_at, created_by)
    VALUES (?, ?, 'Synthetic Team', 'synthetic team', ?, NULL, 1, ?, ?)`, team, siteId, company, at, owner);
  await db.run(`INSERT INTO project_structure (id, site_id, wbs_code, level, is_synthetic, missing_from_source, created_at)
    VALUES (?, ?, 'WBS-01.02', 2, FALSE, FALSE, ?)`, wbs, siteId, at);
  return { po, poItem, itp, asset, company, team, wbs, item };
}
