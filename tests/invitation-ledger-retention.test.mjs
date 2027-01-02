// M3 / D2 (F-04 R1): acceptance tests for the invitation ledger retention
// purge (`purgeLedgerOlderThan`). Isolated DBs only: in-memory SQLite and
// PGlite (or the real test PostgreSQL when DB_DRIVER=pg), following the
// invitation-governance driver loop. No real database is touched, and there
// is no dry-run mode in the module or the CLI to exercise: every purge here
// runs against the disposable fixture, which is the dry-run equivalent.
//
// Retention window: the code default is a fixed 365 days
// (DEFAULT_LEDGER_RETENTION_DAYS). Twelve calendar months are 365 days only
// when no 29 February falls inside the window, and 366 otherwise, so the
// fixed-day window can be one day shorter than "12 months". This suite pins
// the implemented 365-day behaviour; changing the policy is out of scope.
//
// Stored `at` values: every module writer stores `Date.toISOString()` (UTC,
// millisecond precision), and the purge compares against a cutoff in the
// same form. On PostgreSQL `at` is TIMESTAMPTZ, so offset-expressed values
// are normalised by the database and compare as instants. On SQLite `at` is
// TEXT and the comparison is lexical, which is only sound for the canonical
// UTC form the module writes; the offset-instant subtest below therefore
// runs on the pg driver and is skipped on SQLite (see the PR finding).
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { translatePlaceholders } from '../server/storage/pg.mjs';
import { openSqliteTestDb, openTestDb, isPg } from './helpers/db.mjs';
import { migrate } from '../server/migrations/index.mjs';
import { RepositoryError } from '../server/repository.mjs';
import {
  DEFAULT_LEDGER_RETENTION_DAYS,
  ledgerRetentionDays,
  purgeLedgerOlderThan,
} from '../server/invitation-governance.mjs';

const DAY_MS = 24 * 60 * 60 * 1000;
const NOW_ISO = '2026-01-15T12:00:00.000Z';
const NOW_MS = Date.parse(NOW_ISO);
const CUTOFF_ISO = new Date(NOW_MS - DEFAULT_LEDGER_RETENTION_DAYS * DAY_MS).toISOString();
const BEFORE_MS = '2025-01-15T11:59:59.999Z'; // cutoff - 1 ms
const AFTER_MS = '2025-01-15T12:00:00.001Z'; // cutoff + 1 ms
const OLD = '2024-01-01T00:00:00.000Z';
const hmacFor = () => randomBytes(32).toString('hex');

async function temporaryPGlite(t) {
  const pg = new PGlite();
  t.after(() => pg.close());
  await pg.exec('CREATE SCHEMA migration_test; SET search_path TO migration_test;');
  const adapt = connection => ({
    exec: sql => connection.exec(sql),
    get: async (sql, ...params) => (await connection.query(translatePlaceholders(sql), params)).rows[0],
    all: async (sql, ...params) => (await connection.query(translatePlaceholders(sql), params)).rows,
    run: (sql, ...params) => connection.query(translatePlaceholders(sql), params),
  });
  return { db: { ...adapt(pg), transaction: fn => pg.transaction(tx => fn(adapt(tx))) }, pg };
}

async function expectCode(promise, code) {
  let caught;
  try { await promise; } catch (error) { caught = error; }
  assert.ok(caught instanceof RepositoryError, `expected RepositoryError ${code}, got: ${caught}`);
  assert.equal(caught.code, code);
  return caught;
}

for (const driver of ['sqlite', 'pg']) {
  test(`invitation ledger retention purge ${driver}`, async t => {
    let db;
    if (driver === 'sqlite') {
      const database = await openSqliteTestDb();
      db = database.db;
      t.after(() => database.close());
    } else if (isPg) {
      const database = await openTestDb();
      db = database.db;
      t.after(() => database.close());
    } else {
      const database = await temporaryPGlite(t);
      db = database.db;
      await migrate(db, { driver: 'pg', demoSandbox: false });
    }

    const seedHead = async ats => {
      const id = randomUUID();
      await db.run(`INSERT INTO invitation_requests
        (id, status, requested_at, updated_at, requester_kind, requester_ref,
         subject_email_hmac, hmac_key_id, subject_organisation, purpose)
        VALUES (?, 'denied', ?, ?, 'owner_initiated', 'owner-1', ?, 'key-1',
                'Synthetic organisation', 'Synthetic purpose')`,
        id, ats[0], ats[0], hmacFor());
      let version = 0;
      for (const at of ats) {
        await db.run(`INSERT INTO invitation_request_events
          (id, request_id, event, actor_kind, actor_ref, at, version)
          VALUES (?, ?, 'requested', 'user', 'user-1', ?, ?)`,
          randomUUID(), id, at, ++version);
      }
      return id;
    };
    const headOf = id => db.get('SELECT id FROM invitation_requests WHERE id = ?', id);
    const eventsOf = async id => {
      const rows = await db.all(
        'SELECT at FROM invitation_request_events WHERE request_id = ? ORDER BY version', id);
      return rows.map(row => new Date(row.at).toISOString());
    };
    const totals = async () => ({
      heads: Number((await db.get('SELECT count(*) AS total FROM invitation_requests')).total),
      events: Number((await db.get('SELECT count(*) AS total FROM invitation_request_events')).total),
    });
    const purge = (options = {}) => purgeLedgerOlderThan(db, { now: NOW_ISO, days: 365, ...options });

    assert.equal(CUTOFF_ISO, '2025-01-15T12:00:00.000Z');

    await t.test('an empty ledger purges nothing', async () => {
      assert.deepEqual(await purge(), { deleted_events: 0, deleted_heads: 0 });
    });

    await t.test('a head with every event before the cutoff is removed with all its events', async () => {
      const id = await seedHead([OLD, BEFORE_MS]);
      assert.deepEqual(await purge(), { deleted_events: 2, deleted_heads: 1 });
      assert.equal(await headOf(id), undefined);
      assert.deepEqual(await eventsOf(id), []);
    });

    await t.test('a second consecutive run is idempotent and changes nothing', async () => {
      const before = await totals();
      assert.deepEqual(await purge(), { deleted_events: 0, deleted_heads: 0 });
      assert.deepEqual(await totals(), before);
    });

    await t.test('a head with any event at or after the cutoff stays with its whole history', async () => {
      const id = await seedHead([OLD, '2025-01-16T12:00:00.000Z']);
      assert.deepEqual(await purge(), { deleted_events: 0, deleted_heads: 0 });
      assert.ok(await headOf(id));
      assert.deepEqual(await eventsOf(id), [OLD, '2025-01-16T12:00:00.000Z']);
    });

    await t.test('an event exactly at the cutoff retains the head; 1 ms before does not', async () => {
      const exact = await seedHead([BEFORE_MS, CUTOFF_ISO]);
      assert.deepEqual(await purge(), { deleted_events: 0, deleted_heads: 0 });
      assert.ok(await headOf(exact));
      assert.deepEqual(await eventsOf(exact), [BEFORE_MS, CUTOFF_ISO]);

      const justBefore = await seedHead([BEFORE_MS]);
      assert.deepEqual(await purge(), { deleted_events: 1, deleted_heads: 1 });
      assert.equal(await headOf(justBefore), undefined);
    });

    await t.test('options.now as a Date-object reference cuts off at the same instant', async () => {
      const id = await seedHead([BEFORE_MS]);
      assert.deepEqual(await purge({ now: new Date(NOW_MS) }), { deleted_events: 1, deleted_heads: 1 });
      assert.equal(await headOf(id), undefined);
    });

    await t.test('options.now expressed with a non-UTC offset denotes the same instant', async () => {
      // 14:00 at +02:00 and 07:00 at -05:00 are both 12:00 UTC, so the cutoff
      // is unchanged: cutoff-1ms is purged and the exact cutoff is retained.
      for (const now of ['2026-01-15T14:00:00.000+02:00', '2026-01-15T07:00:00.000-05:00']) {
        const before = await seedHead([BEFORE_MS]);
        assert.deepEqual(await purge({ now }), { deleted_events: 1, deleted_heads: 1 });
        assert.equal(await headOf(before), undefined);
        const exact = await seedHead([CUTOFF_ISO]);
        assert.deepEqual(await purge({ now }), { deleted_events: 0, deleted_heads: 0 });
        assert.ok(await headOf(exact));
      }
    });

    await t.test('the cutoff does not depend on the process timezone', async () => {
      const previous = process.env.TZ;
      process.env.TZ = 'America/New_York';
      try {
        const id = await seedHead([BEFORE_MS]);
        assert.deepEqual(await purge(), { deleted_events: 1, deleted_heads: 1 });
        assert.equal(await headOf(id), undefined);
        const exact = await seedHead([CUTOFF_ISO]);
        assert.deepEqual(await purge(), { deleted_events: 0, deleted_heads: 0 });
        assert.ok(await headOf(exact));
      } finally {
        if (previous === undefined) delete process.env.TZ;
        else process.env.TZ = previous;
      }
    });

    await t.test('an invalid options.now is rejected without touching the ledger', async () => {
      const id = await seedHead([BEFORE_MS]);
      const before = await totals();
      await expectCode(purge({ now: 'not-a-timestamp' }), 'VALIDATION_ERROR');
      await expectCode(purge({ now: 12345 }), 'VALIDATION_ERROR');
      assert.deepEqual(await totals(), before);
      assert.ok(await headOf(id));
      // Clean up the still-eligible head so later exact counts stay exact.
      assert.deepEqual(await purge(), { deleted_events: 1, deleted_heads: 1 });
    });

    await t.test('stored instants expressed with a non-UTC offset compare as instants', async t2 => {
      if (driver !== 'pg') {
        // SQLite stores `at` as TEXT and compares lexically; that is sound
        // only for the canonical UTC form every module writer stores. The
        // offset behaviour on SQLite is reported as a PR finding, not
        // asserted here. TIMESTAMPTZ (pg) normalises offsets to instants.
        t2.skip('SQLite TEXT comparison is lexical; offset instants are covered on the pg driver');
        return;
      }
      // 13:59:59.999+02:00 is 11:59:59.999Z, 1 ms before the cutoff.
      const before = await seedHead(['2025-01-15T13:59:59.999+02:00']);
      assert.deepEqual(await purge(), { deleted_events: 1, deleted_heads: 1 });
      assert.equal(await headOf(before), undefined);
      // 07:00:00.001-05:00 is 12:00:00.001Z, 1 ms after the cutoff.
      const after = await seedHead(['2025-01-15T07:00:00.001-05:00']);
      assert.deepEqual(await purge(), { deleted_events: 0, deleted_heads: 0 });
      assert.ok(await headOf(after));
      assert.deepEqual(await eventsOf(after), [AFTER_MS]);
      // 14:00:00.000+02:00 is exactly the cutoff instant.
      const exact = await seedHead(['2025-01-15T14:00:00.000+02:00']);
      assert.deepEqual(await purge(), { deleted_events: 0, deleted_heads: 0 });
      assert.ok(await headOf(exact));
    });

    await t.test('the default retention is 365 days and RETENTION_LEDGER_DAYS overrides it', async () => {
      assert.equal(DEFAULT_LEDGER_RETENTION_DAYS, 365);
      assert.equal(ledgerRetentionDays({}), 365);
      assert.equal(ledgerRetentionDays({ RETENTION_LEDGER_DAYS: '' }), 365);
      assert.equal(ledgerRetentionDays({ RETENTION_LEDGER_DAYS: '30' }), 30);
      assert.equal(ledgerRetentionDays({ RETENTION_LEDGER_DAYS: ' 30 ' }), 30);

      const previous = process.env.RETENTION_LEDGER_DAYS;
      const at31Days = new Date(NOW_MS - 31 * DAY_MS).toISOString();
      try {
        process.env.RETENTION_LEDGER_DAYS = '30';
        // 31 days old: inside the 365-day default, outside a 30-day window.
        // The 30-day purge also collects earlier subtests' retained heads
        // (their newest events are ~1 year before NOW), so its totals are
        // not exact here; the target/control outcomes below are the proof.
        const id = await seedHead([at31Days]);
        const control = await seedHead([new Date(NOW_MS - 10 * DAY_MS).toISOString()]);
        const result = await purgeLedgerOlderThan(db, { now: NOW_ISO });
        assert.ok(result.deleted_heads >= 1 && result.deleted_events >= result.deleted_heads);
        assert.equal(await headOf(id), undefined);
        assert.ok(await headOf(control));
        // An explicit days option wins over the environment.
        const kept = await seedHead([at31Days]);
        assert.deepEqual(await purge({}), { deleted_events: 0, deleted_heads: 0 });
        assert.ok(await headOf(kept));
      } finally {
        if (previous === undefined) delete process.env.RETENTION_LEDGER_DAYS;
        else process.env.RETENTION_LEDGER_DAYS = previous;
      }
    });

    await t.test('invalid retention configuration is rejected without touching the ledger', async () => {
      for (const raw of ['abc', '0', '-1', '1.5']) {
        assert.throws(
          () => ledgerRetentionDays({ RETENTION_LEDGER_DAYS: raw }),
          error => error instanceof RepositoryError && error.code === 'RETENTION_LEDGER_DAYS_INVALID');
      }
      const id = await seedHead([BEFORE_MS]);
      const before = await totals();
      for (const days of [0, -1, 1.5, '30', Number.NaN]) {
        await expectCode(purgeLedgerOlderThan(db, { now: NOW_ISO, days }), 'RETENTION_DAYS_INVALID');
      }
      const previous = process.env.RETENTION_LEDGER_DAYS;
      process.env.RETENTION_LEDGER_DAYS = 'abc';
      try {
        await expectCode(purgeLedgerOlderThan(db, { now: NOW_ISO }), 'RETENTION_LEDGER_DAYS_INVALID');
      } finally {
        if (previous === undefined) delete process.env.RETENTION_LEDGER_DAYS;
        else process.env.RETENTION_LEDGER_DAYS = previous;
      }
      assert.deepEqual(await totals(), before);
      assert.ok(await headOf(id));
    });
  });
}
