import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { translatePlaceholders } from '../server/storage/pg.mjs';
import { openSqliteTestDb, openTestDb, isPg } from './helpers/db.mjs';
import { migrate } from '../server/migrations/index.mjs';

const at = '2026-02-01T08:00:00.000Z';
const hmacFor = () => randomBytes(32).toString('hex');

const requestColumns = [
  'id', 'status', 'version', 'requested_at', 'updated_at', 'requester_kind',
  'requester_ref', 'subject_email_hmac', 'hmac_key_id', 'subject_organisation', 'purpose',
  'site_id', 'site_role', 'approved_at', 'approver_ref', 'approval_ref',
  'approval_valid_until', 'invitation_id', 'access_expires_at', 'revoked_at', 'revoke_reason',
];
const eventColumns = ['id', 'request_id', 'event', 'actor_kind', 'actor_ref', 'at', 'note', 'version'];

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

for (const driver of ['sqlite', 'pg']) {
  test(`invitation governance ledger schema ${driver}`, async t => {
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

    const columnsOf = async table => driver === 'sqlite'
      ? (await db.all(`PRAGMA table_info(${table})`)).map(column => column.name)
      : (await db.all(`SELECT column_name AS name FROM information_schema.columns
          WHERE table_schema = current_schema() AND table_name = '${table}' ORDER BY ordinal_position`))
        .map(column => column.name);

    const insertRequest = async (overrides = {}) => {
      const values = {
        id: randomUUID(),
        status: 'requested',
        requested_at: at,
        updated_at: at,
        requester_kind: 'owner_initiated',
        requester_ref: 'owner-1',
        subject_email_hmac: hmacFor(),
        hmac_key_id: 'key-1',
        subject_organisation: 'Synthetic organisation',
        purpose: 'Synthetic purpose',
        ...overrides,
      };
      await db.run(`INSERT INTO invitation_requests
        (id, status, requested_at, updated_at, requester_kind, requester_ref, subject_email_hmac,
         hmac_key_id, subject_organisation, purpose, site_id, site_role, approved_at,
         approver_ref, approval_ref, approval_valid_until, invitation_id, access_expires_at,
         revoked_at, revoke_reason)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        values.id, values.status, values.requested_at, values.updated_at, values.requester_kind,
        values.requester_ref, values.subject_email_hmac, values.hmac_key_id,
        values.subject_organisation, values.purpose, values.site_id ?? null, values.site_role ?? null,
        values.approved_at ?? null, values.approver_ref ?? null, values.approval_ref ?? null,
        values.approval_valid_until ?? null, values.invitation_id ?? null, values.access_expires_at ?? null,
        values.revoked_at ?? null, values.revoke_reason ?? null);
      return values.id;
    };
    const updateRequest = (id, assignments) => {
      const columns = Object.keys(assignments);
      const sql = `UPDATE invitation_requests SET ${columns.map(column => `${column} = ?`).join(', ')} WHERE id = ?`;
      return db.run(sql, ...Object.values(assignments), id);
    };
    const insertEvent = async (overrides = {}) => {
      const values = {
        id: randomUUID(),
        request_id: '',
        event: 'requested',
        actor_kind: 'user',
        actor_ref: 'user-1',
        at,
        version: 1,
        ...overrides,
      };
      await db.run(`INSERT INTO invitation_request_events
        (id, request_id, event, actor_kind, actor_ref, at, version)
        VALUES (?, ?, ?, ?, ?, ?, ?)`,
        values.id, values.request_id, values.event, values.actor_kind, values.actor_ref, values.at, values.version);
      return values.id;
    };
    const countRequests = async () => (await db.get('SELECT count(*) AS total FROM invitation_requests')).total;

    await t.test('both tables exist after migrations with the expected columns', async () => {
      const names = driver === 'sqlite'
        ? (await db.all(`SELECT name FROM sqlite_schema WHERE type = 'table' AND name LIKE 'invitation_request%' ORDER BY name`)).map(row => row.name)
        : (await db.all(`SELECT table_name AS name FROM information_schema.tables
            WHERE table_schema = current_schema() AND table_name LIKE 'invitation_request%' ORDER BY table_name`)).map(row => row.name);
      assert.deepEqual(names, ['invitation_request_events', 'invitation_requests']);
      assert.deepEqual(await columnsOf('invitation_requests'), requestColumns);
      assert.deepEqual(await columnsOf('invitation_request_events'), eventColumns);
      assert.deepEqual(await db.all('SELECT * FROM invitation_requests'), []);
      assert.deepEqual(await db.all('SELECT * FROM invitation_request_events'), []);
      assert.equal(await migrate(db, { driver, demoSandbox: false }), 0);
    });

    await t.test('a valid insert is accepted and every CHECK rejects invalid input', async () => {
      const validId = await insertRequest({
        status: 'approved',
        approved_at: at,
        approver_ref: 'approver-1',
        approval_ref: 'approval-1',
        approval_valid_until: '2026-03-01T08:00:00.000Z',
      });
      const valid = await db.get('SELECT status, approved_at, approver_ref, approval_ref, approval_valid_until FROM invitation_requests WHERE id = ?', validId);
      assert.equal(valid.status, 'approved');
      assert.equal(valid.approver_ref, 'approver-1');

      await assert.rejects(() => insertRequest({ status: 'unknown' }), /check/i);
      await assert.rejects(() => insertRequest({ requester_kind: 'external' }), /check/i);
      await assert.rejects(() => insertRequest({ subject_email_hmac: 'z'.repeat(64) }), /check/i);
      await assert.rejects(() => insertRequest({ subject_email_hmac: 'a'.repeat(63) }), /check/i);
      await assert.rejects(() => insertRequest({ subject_email_hmac: 'A'.repeat(64) }), /check/i);
      await assert.rejects(() => insertRequest({ purpose: '' }), /check/i);
      await assert.rejects(() => insertRequest({ subject_organisation: '' }), /check/i);
      await assert.rejects(() => insertRequest({ site_role: 'admin' }), /check/i);
      await assert.rejects(() => insertRequest({ status: 'approved' }), /check/i);
      await assert.rejects(() => insertRequest({ status: 'revoked' }), /check/i);
      // Fresh refs: approval-1 above is taken (migration 128 unique index),
      // and these two must fail on the validity CHECK, not on uniqueness.
      await assert.rejects(() => insertRequest({ status: 'approved', approved_at: at,
        approver_ref: 'approver-1', approval_ref: 'approval-2', approval_valid_until: at }), /check/i);
      await assert.rejects(() => insertRequest({ status: 'approved', approved_at: at,
        approver_ref: 'approver-1', approval_ref: 'approval-3', approval_valid_until: '2026-01-01T00:00:00.000Z' }), /check/i);

      const id = await insertRequest();
      await assert.rejects(() => updateRequest(id, { status: 'unknown' }), /check/i);
      await assert.rejects(() => updateRequest(id, { site_role: 'admin' }), /check/i);
    });

    await t.test('the live-subject unique index rejects a second live request and allows a new one after a terminal status', async () => {
      for (const terminal of ['denied', 'expired', 'revoked', 'access_expired']) {
        const subjectHmac = hmacFor();
        const firstId = await insertRequest({ subject_email_hmac: subjectHmac });
        await assert.rejects(() => insertRequest({ subject_email_hmac: subjectHmac }), /unique/i);
        await updateRequest(firstId, terminal === 'revoked'
          ? { status: 'revoked', revoked_at: at }
          : { status: terminal });
        await insertRequest({ subject_email_hmac: subjectHmac });
      }
    });

    await t.test('identity columns of the head are immutable; other fields stay updatable', async () => {
      const id = await insertRequest();
      await assert.rejects(() => updateRequest(id, { id: randomUUID() }), /identity/i);
      await assert.rejects(() => updateRequest(id, { requested_at: '2026-03-01T00:00:00.000Z' }), /identity/i);
      await assert.rejects(() => updateRequest(id, { requester_kind: 'external_request' }), /identity/i);
      await assert.rejects(() => updateRequest(id, { requester_ref: 'someone-else' }), /identity/i);
      await assert.rejects(() => updateRequest(id, { subject_email_hmac: hmacFor() }), /identity/i);
      await assert.rejects(() => updateRequest(id, { hmac_key_id: 'other-key' }), /identity/i);
      await assert.rejects(() => updateRequest(id, { subject_organisation: 'Other organisation' }), /identity/i);
      await assert.rejects(() => updateRequest(id, { purpose: 'Other purpose' }), /identity/i);
      await updateRequest(id, { status: 'verified' });
      await updateRequest(id, { updated_at: '2026-02-03T08:00:00.000Z' });
      const row = await db.get('SELECT status, updated_at FROM invitation_requests WHERE id = ?', id);
      assert.equal(row.status, 'verified');
      assert.equal(new Date(row.updated_at).toISOString(), new Date('2026-02-03T08:00:00.000Z').toISOString());
    });

    await t.test('events are append-only and cascade from their head', async () => {
      const id = await insertRequest();
      const event = await insertEvent({ request_id: id });
      assert.ok(await db.get('SELECT * FROM invitation_request_events WHERE id = ?', event));
      await assert.rejects(() => db.run('UPDATE invitation_request_events SET note = ? WHERE id = ?', 'x', event), /append-only/i);
      await assert.rejects(() => db.run('DELETE FROM invitation_request_events WHERE id = ?', event), /append-only/i);
      await assert.rejects(() => insertEvent({ request_id: id }), /unique/i);
      await assert.rejects(() => insertEvent({ request_id: id, event: 'nonsense', version: 2 }), /check/i);
      await assert.rejects(() => insertEvent({ request_id: id, actor_kind: 'robot', version: 2 }), /check/i);
      await insertEvent({ request_id: id, actor_ref: 'not-a-user-id', version: 2 });
      if (driver === 'pg') {
        await assert.rejects(() => db.exec('TRUNCATE TABLE invitation_request_events'), /append-only/i);
      }
      await db.run('DELETE FROM invitation_requests WHERE id = ?', id);
      assert.deepEqual(await db.all('SELECT * FROM invitation_request_events WHERE request_id = ?', id), []);
    });

    await t.test('site_id becomes NULL when the site is deleted and the request survives', async () => {
      const siteId = randomUUID();
      await db.run('INSERT INTO sites (id, code, name, created_at) VALUES (?, ?, ?, ?)', siteId, 'LEDGER', 'Synthetic ledger site', at);
      const id = await insertRequest({ site_id: siteId });
      await db.run('DELETE FROM sites WHERE id = ?', siteId);
      const row = await db.get('SELECT * FROM invitation_requests WHERE id = ?', id);
      assert.ok(row);
      assert.equal(row.site_id, null);
    });
  });
}
