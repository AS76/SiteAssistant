import test from './helpers/exclusion.mjs';
import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { SqliteStorage } from '../server/storage/sqlite.mjs';
import { translatePlaceholders } from '../server/storage/pg.mjs';
import { migrate } from '../server/migrations/index.mjs';
import { createSite } from '../server/repository.mjs';
import { appendAuditEvent, listAuditEvents } from '../server/audit.mjs';
import { createHseEvent, updateHseEvent, deleteHseEvent, listHseEvents } from '../server/hse.mjs';
import { authFixture } from './helpers/auth.mjs';

async function database(t, driver) {
  let db;
  if (driver === 'sqlite') {
    db = new SqliteStorage(':memory:');
    await db.exec('PRAGMA foreign_keys = ON');
    t.after(() => db.close());
  } else {
    const pg = new PGlite();
    t.after(() => pg.close());
    const adapt = connection => ({
      exec: sql => connection.exec(sql),
      all: async (sql, ...values) => (await connection.query(translatePlaceholders(sql), values)).rows,
      get: async (sql, ...values) => (await connection.query(translatePlaceholders(sql), values)).rows[0],
      run: async (sql, ...values) => ({ rowCount: (await connection.query(translatePlaceholders(sql), values)).affectedRows }),
      isUniqueViolation: error => error.code === '23505',
    });
    db = { ...adapt(pg), transaction: fn => pg.transaction(tx => fn(adapt(tx))) };
  }
  await migrate(db, { driver });
  return db;
}

const minimizedFields = ['persons_involved', 'notes', 'measures', 'location'];
const sentinels = {
  location: 'SENTINEL-LOCATION-F24',
  persons_involved: 424242,
  measures: 'SENTINEL-MEASURES-F24',
  notes: 'SENTINEL-NOTES-F24',
};
const nextSentinels = {
  location: 'SENTINEL-LOCATION-F24-NEXT',
  persons_involved: 525252,
  measures: 'SENTINEL-MEASURES-F24-NEXT',
  notes: 'SENTINEL-NOTES-F24-NEXT',
};

for (const driver of ['sqlite', 'pg']) test(`HSE audit minimization ${driver}`, async t => {
  const db = await database(t, driver);
  const { users } = await authFixture(db);
  const site = await createSite(db, { code: randomUUID(), name: 'Synthetic F24 site' });
  for (const role of ['owner', 'editor']) {
    await db.run('INSERT INTO site_members VALUES (?, ?, ?)', site.id, users[role].id, role);
  }
  const deviationId = randomUUID();
  await db.run('INSERT INTO deviations (id, site_id, title, created_at) VALUES (?, ?, ?, ?)',
    deviationId, site.id, 'Synthetic F24 deviation', new Date().toISOString());

  const auditFor = id => listAuditEvents(db, { siteId: site.id, entityType: 'hse_event', entityId: id }, users.owner);
  const assertMinimized = (rawChanges, ...values) => {
    const parsed = JSON.parse(rawChanges);
    for (const field of minimizedFields) t.assert.strictEqual(Object.hasOwn(parsed, field), false, `${field} must be omitted`);
    for (const value of values) {
      if (value != null) t.assert.ok(!rawChanges.includes(String(value)), `audit changes must not contain ${value}`);
    }
    return parsed;
  };

  await t.test('create, update and delete omit narrative values but keep proof and non-sensitive diffs', async t => {
    const row = await createHseEvent(db, {
      siteId: site.id, eventNo: 'SYN-F24-001', type: 'near_miss', severity: 'low',
      occurredOn: '2026-11-10', deviationId, ...sentinels,
    }, users.editor);
    // Domain behaviour is unchanged: the HSE row itself keeps every field.
    t.assert.strictEqual(row.location, sentinels.location);
    t.assert.strictEqual(row.persons_involved, sentinels.persons_involved);
    t.assert.strictEqual(row.measures, sentinels.measures);
    t.assert.strictEqual(row.notes, sentinels.notes);

    let audit = await auditFor(row.id);
    t.assert.strictEqual(audit.length, 1);
    t.assert.strictEqual(audit[0].entity_type, 'hse_event');
    t.assert.strictEqual(audit[0].entity_id, row.id);
    t.assert.strictEqual(audit[0].site_id, site.id);
    t.assert.strictEqual(audit[0].action, 'create');
    t.assert.strictEqual(audit[0].actor, users.editor.id);
    t.assert.strictEqual(new Date(audit[0].at).toISOString(), audit[0].at);
    let changes = assertMinimized(audit[0].changes, ...Object.values(sentinels));
    t.assert.strictEqual(changes.id, row.id);
    t.assert.strictEqual(changes.site_id, site.id);
    t.assert.strictEqual(changes.event_no, 'SYN-F24-001');
    t.assert.strictEqual(changes.type, 'near_miss');
    t.assert.strictEqual(changes.severity, 'low');
    t.assert.strictEqual(String(changes.occurred_on).slice(0, 10), '2026-11-10');
    t.assert.strictEqual(changes.deviation_id, deviationId);

    const historicalId = randomUUID();
    const historicalChanges = JSON.stringify({ notes: sentinels.notes, severity: 'low' });
    await db.run(`INSERT INTO audit_events (id, site_id, entity_type, entity_id, action, at, actor, changes)
      VALUES (?, ?, 'hse_event', ?, 'create', ?, ?, ?)`,
    historicalId, site.id, row.id, '2026-01-01T00:00:00.000Z', users.editor.id, historicalChanges);

    const updated = await updateHseEvent(db, row.id, { severity: 'high', ...nextSentinels }, users.owner);
    t.assert.strictEqual(updated.severity, 'high');
    t.assert.strictEqual(updated.notes, nextSentinels.notes);
    audit = await auditFor(row.id);
    const update = audit.find(event => event.action === 'update');
    t.assert.ok(update);
    t.assert.strictEqual(update.actor, users.owner.id);
    changes = assertMinimized(update.changes, ...Object.values(sentinels), ...Object.values(nextSentinels));
    t.assert.deepStrictEqual(changes.severity, { from: 'low', to: 'high' });

    // A notes-only update yields an empty/minimal diff and leaks neither side.
    await updateHseEvent(db, row.id, { notes: 'SENTINEL-NOTES-F24-ONLY' }, users.editor);
    audit = await auditFor(row.id);
    const notesOnly = audit.filter(event => event.action === 'update').find(event => event.changes === '{}');
    t.assert.ok(notesOnly);
    changes = assertMinimized(notesOnly.changes, nextSentinels.notes, 'SENTINEL-NOTES-F24-ONLY');
    t.assert.deepStrictEqual(changes, {});

    await deleteHseEvent(db, row.id, users.editor);
    t.assert.deepStrictEqual(await listHseEvents(db, { siteId: site.id }, users.owner), []);
    // The soft-deleted domain row still keeps its values; only audit snapshots change.
    const stored = await db.get('SELECT location, persons_involved, measures, notes, deleted_at FROM hse_events WHERE id = ?', row.id);
    t.assert.strictEqual(stored.notes, 'SENTINEL-NOTES-F24-ONLY');
    t.assert.ok(stored.deleted_at);
    audit = await auditFor(row.id);
    const deletion = audit.find(event => event.action === 'delete');
    t.assert.ok(deletion);
    t.assert.strictEqual(deletion.actor, users.editor.id);
    t.assert.strictEqual(deletion.at, new Date(stored.deleted_at).toISOString());
    changes = assertMinimized(deletion.changes,
      sentinels.location, sentinels.measures, sentinels.notes, nextSentinels.location, nextSentinels.measures,
      nextSentinels.notes, 'SENTINEL-NOTES-F24-ONLY', String(sentinels.persons_involved), String(nextSentinels.persons_involved));
    t.assert.strictEqual(changes.id, row.id);
    t.assert.strictEqual(changes.event_no, 'SYN-F24-001');
    t.assert.strictEqual(changes.severity, 'high');
    t.assert.strictEqual(changes.deviation_id, deviationId);

    // Historical rows are never rewritten by the new path.
    const historical = await db.get('SELECT changes FROM audit_events WHERE id = ?', historicalId);
    t.assert.strictEqual(historical.changes, historicalChanges);
  });

  await t.test('the top-level audit note (motivation) is preserved while minimized fields stay out', async t => {
    const row = await createHseEvent(db, {
      siteId: site.id, type: 'observation', severity: 'medium', occurredOn: '2026-11-11', ...sentinels,
    }, users.editor);
    await db.transaction(tx => appendAuditEvent(tx, {
      entityType: 'hse_event', action: 'update',
      before: { ...row, severity: 'medium' },
      after: { ...row, severity: 'high', notes: nextSentinels.notes },
      actor: users.owner.id, note: 'Synthetic motivation F24',
    }));
    const audit = await auditFor(row.id);
    const noted = audit.find(event => JSON.parse(event.changes).note === 'Synthetic motivation F24');
    t.assert.ok(noted);
    const changes = assertMinimized(noted.changes, ...Object.values(sentinels), ...Object.values(nextSentinels));
    t.assert.deepStrictEqual(changes.severity, { from: 'medium', to: 'high' });
    t.assert.strictEqual(changes.note, 'Synthetic motivation F24');
  });
});
