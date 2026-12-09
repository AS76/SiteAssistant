import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';

import { createServer } from '../server/http.mjs';
import { createLoginLimiter, hashPassword, login } from '../server/auth.mjs';
import { migrate } from '../server/migrations/index.mjs';
import { createSite } from '../server/repository.mjs';
import { translatePlaceholders } from '../server/storage/pg.mjs';
import { commitmentDeadline } from '../server/weekly-commitments.mjs';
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
    const fixture = async (label = 'weekly') => {
      const site = await createSite(db, { code: `WC-${randomUUID().slice(0, 8)}`, name: `Synthetic ${label} site` });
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
      const send = (path, { method = 'GET', body, cookie = cookies.owner } = {}) =>
        request(`${base}${path}`, { method, body, cookie });
      return { site, users, cookies, task, send };
    };

    const propose = (f, taskId, extra = {}, cookie = f.cookies.editor) => f.send('', {
      method: 'POST', cookie,
      body: { task_id: taskId, result: 'Synthetic result delivered', criterion: 'Observable criterion met', ...extra },
    });
    const take = (f, id, extra = {}, cookie = f.cookies.editor) => f.send(`/${id}/take`, {
      method: 'POST', cookie,
      body: {
        promised_day: PROMISED, confirmation_form: 'structured_confirmation',
        responsible_kind: 'crew', responsible_name: 'Example crew', ...extra,
      },
    });
    const outcome = (f, id, body, cookie = f.cookies.verifier) => f.send(`/${id}/outcome`, { method: 'POST', cookie, body });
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
      await taken(f);
      checked(t, await publish(f), 201);
      const late = await taken(f);
      t.assert.strictEqual(late.status, 'preso');
      const result = checked(t, await ppc(f), 200);
      t.assert.strictEqual(result.denominator, 1);
      t.assert.strictEqual(result.added_after_publication.total, 1);
      t.assert.strictEqual(result.added_after_publication.open, 1);
    });

    await t.test('withdrawn before publication is excluded; cancelled after publication stays at zero', async () => {
      const f = await fixture('withdrawn');
      // Withdrawn proposal: never part of the cohort.
      const withdrawn = checked(t, await propose(f, await f.task()), 201);
      checked(t, await outcome(f, withdrawn.id, { outcome: 'annullato', reason: 'Proposal superseded' }, f.cookies.editor), 200);
      const keptInCohort = await taken(f);
      checked(t, await publish(f), 201);
      // Cancelled after publication: the original stays in the denominator.
      checked(t, await outcome(f, keptInCohort.id, { outcome: 'annullato', reason: 'Crew moved to another front' },
        f.cookies.owner), 200);
      const result = checked(t, await ppc(f), 200);
      t.assert.strictEqual(result.denominator, 1);
      t.assert.strictEqual(result.numerator, 0);
      t.assert.deepStrictEqual(result.cancellations, [{ reason: 'cancelled', count: 1 }]);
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
        confirmation_form: 'structured_confirmation',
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
        confirmation_form: 'structured_confirmation',
      }), 409, 'CONFIRMATION_IN_FUTURE');
    });

    await t.test('changing the site calendar after publication does not move a published deadline', async () => {
      const f = await fixture('frozen-calendar');
      const commitment = await taken(f);
      checked(t, await publish(f), 201);
      const before = checked(t, await ppc(f), 200);

      const siteBefore = await db.get('SELECT time_zone, day_cutoff_time FROM sites WHERE id = ?', f.site.id);

      // The operator moves the site to another time zone with a different cutoff.
      await db.run('UPDATE sites SET time_zone = ?, day_cutoff_time = ? WHERE id = ?',
        'Pacific/Auckland', '23:00', f.site.id);

      const after = checked(t, await ppc(f), 200);
      t.assert.strictEqual(after.week_end, before.week_end);
      const stored = await db.get(
        'SELECT promised_time_zone, promised_day_cutoff FROM weekly_commitments WHERE id = ?', commitment.id);
      t.assert.strictEqual(stored.promised_time_zone, siteBefore.time_zone,
        'the promise keeps the calendar in force when it was taken');
      t.assert.strictEqual(stored.promised_day_cutoff, siteBefore.day_cutoff_time);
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
      checked(t, await ppc(a, WEEK, outsiderCookie), 403, 'FORBIDDEN');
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
      const result = checked(t, await ppc(f), 200);
      t.assert.strictEqual(result.denominator, 1);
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
  });
}
