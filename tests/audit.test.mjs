import test from './helpers/exclusion.mjs';
import { randomUUID } from 'node:crypto';
import { readdir } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { SqliteStorage } from '../server/storage/sqlite.mjs';
import { translatePlaceholders } from '../server/storage/pg.mjs';
import { migrate, applyMigration } from '../server/migrations/index.mjs';
import { createSite } from '../server/repository.mjs';
import { listAuditEvents, countAuditEvents } from '../server/audit.mjs';
import { createHseEvent, updateHseEvent, deleteHseEvent, listHseEvents, hseSummary } from '../server/hse.mjs';
import { createCertification, updateCertification, deleteCertification, listCertifications, certificationSummary } from '../server/certifications.mjs';
import { createTool, updateTool, deleteTool, listTools } from '../server/tools.mjs';
import { saveModuleAccess } from '../server/module-access.mjs';
import { createServer } from '../server/http.mjs';
import { authFixture, requestListener } from './helpers/auth.mjs';
import { assertUpgrade } from './helpers/migrations.mjs';

// Same in-process PostgreSQL adapter as the HSE suite; no database service required.
async function database(t, driver, initialize = true) {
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
  if (initialize) await migrate(db, { driver });
  return db;
}
const plain = value => JSON.parse(JSON.stringify(value));
const hseMinimized = new Set(['persons_involved', 'notes', 'measures', 'location']);
const withoutMinimized = (module, row) => module.type === 'hse_event'
  ? Object.fromEntries(Object.entries(row).filter(([key]) => !hseMinimized.has(key))) : row;
// Raw DATE values from PGlite are Dates; audit preserves calendar dates as strings.
const snapshot = (module, row) => {
  const result = plain(row);
  for (const field of module.dates ?? []) if (result[field] !== null) result[field] = result[field].slice(0, 10);
  return result;
};
const modules = [
  { type: 'hse_event', table: 'hse_events', path: 'hse-events', module: 'hse',
    dates: ['occurred_on'],
    create: createHseEvent, update: updateHseEvent, remove: deleteHseEvent, list: listHseEvents,
    input: () => ({ type: 'near_miss', severity: 'low', occurredOn: '2026-11-10', personsInvolved: 0 }),
    patch: { severity: 'high', persons_involved: null, notes: null },
    // F-24: minimized hse_event snapshots omit persons_involved/notes/measures/location.
    diff: { severity: { from: 'low', to: 'high' } },
    missing: 'HSE_NOT_FOUND', summary: hseSummary },
  { type: 'certification', table: 'employee_certifications', path: 'certifications', module: 'certifications',
    dates: ['issued_on', 'expires_on'],
    create: createCertification, update: updateCertification, remove: deleteCertification, list: listCertifications,
    input: employeeId => ({ employeeId, category: 'training', name: 'Synthetic training', issuedOn: '2026-01-01', expiresOn: '2027-01-01' }),
    patch: { name: 'Synthetic qualification', notes: null },
    diff: { name: { from: 'Synthetic training', to: 'Synthetic qualification' }, notes: { from: 'Synthetic note', to: null } },
    missing: 'CERT_NOT_FOUND', summary: certificationSummary },
  { type: 'tool', table: 'tools', path: 'tools', module: 'tools',
    create: createTool, update: updateTool, remove: deleteTool, list: listTools,
    input: () => ({ name: 'Synthetic tool' }), patch: { status: 'maintenance', notes: null },
    diff: { status: { from: 'available', to: 'maintenance' }, notes: { from: 'Synthetic note', to: null } }, missing: 'TOOL_NOT_FOUND' },
];

for (const driver of ['sqlite', 'pg']) test(`Audit trail ${driver === 'pg' ? 'PGlite' : driver}`, async t => {
  const db = await database(t, driver);
  const { users, cookies } = await authFixture(db);
  const api = requestListener(createServer(db));
  const fixture = async (roles = ['owner', 'editor', 'verifier', 'viewer'], code = randomUUID()) => {
    const site = await createSite(db, { code, name: 'Synthetic audit site' });
    for (const role of roles) await db.run('INSERT INTO site_members VALUES (?, ?, ?)', site.id, users[role].id, role);
    const employeeId = randomUUID();
    await db.run(`INSERT INTO employees (id, site_id, employee_no, created_at) VALUES (?, ?, ?, ?)`,
      employeeId, site.id, 'SYNTHETIC-001', new Date().toISOString());
    return { site, create: (module, actor = users.editor) => module.create(db, {
      siteId: site.id, ...module.input(employeeId), notes: 'Synthetic note',
    }, actor) };
  };
  const events = (site, module, row) => listAuditEvents(db, { siteId: site.id, entityType: module.type, entityId: row.id }, users.owner);

  for (const module of modules) {
    await t.test(`${module.type}: create, minimal diff, no-op, last snapshot, soft delete and 404`, async t => {
      const f = await fixture();
      const row = await f.create(module);
      let audit = await events(f.site, module, row);
      t.assert.strictEqual(audit.length, 1);
      const created = snapshot(module, await db.get(`SELECT * FROM ${module.table} WHERE id = ?`, row.id));
      t.assert.deepStrictEqual(JSON.parse(audit[0].changes), withoutMinimized(module, Object.fromEntries(Object.entries(created).filter(([, value]) => value !== null))));
      t.assert.strictEqual(audit[0].action, 'create');
      t.assert.strictEqual(audit[0].actor, users.editor.id);
      t.assert.strictEqual(audit[0].actor_name, users.editor.name);
      t.assert.strictEqual(audit[0].site_id, f.site.id);
      t.assert.match(audit[0].id, /^[0-9a-f-]{36}$/);
      t.assert.strictEqual(new Date(audit[0].at).toISOString(), audit[0].at);
      const createEvent = plain(audit[0]);
      const updated = await module.update(db, row.id, module.patch, users.owner);
      audit = await events(f.site, module, row);
      const update = audit.find(event => event.action === 'update');
      t.assert.strictEqual(update.actor, users.owner.id);
      t.assert.deepStrictEqual(JSON.parse(update.changes), module.diff);
      await module.update(db, row.id, {}, users.editor);
      await module.update(db, row.id, module.patch, users.editor);
      audit = await events(f.site, module, row);
      t.assert.strictEqual(audit.filter(event => event.action === 'update' && event.changes === '{}').length, 2);
      const beforeDelete = snapshot(module, await db.get(`SELECT * FROM ${module.table} WHERE id = ?`, row.id));
      await module.remove(db, row.id, users.editor);
      const stored = snapshot(module, await db.get(`SELECT * FROM ${module.table} WHERE id = ?`, row.id));
      t.assert.deepStrictEqual({ ...stored, deleted_at: null }, beforeDelete);
      t.assert.strictEqual(new Date(stored.deleted_at).toISOString(), stored.deleted_at);
      t.assert.deepStrictEqual(await module.list(db, { siteId: f.site.id }, users.owner), []);
      if (module.summary) t.assert.strictEqual((await module.summary(db, { siteId: f.site.id }, users.owner)).total, 0);
      audit = await events(f.site, module, row);
      t.assert.strictEqual(audit.length, 5);
      t.assert.deepStrictEqual(plain(audit.find(event => event.action === 'create')), createEvent);
      const deletion = audit.find(event => event.action === 'delete');
      t.assert.strictEqual(deletion.actor, users.editor.id);
      t.assert.strictEqual(deletion.at, stored.deleted_at);
      t.assert.deepStrictEqual(JSON.parse(deletion.changes), withoutMinimized(module, beforeDelete));
      if (module.type === 'certification') {
        t.assert.strictEqual(Object.hasOwn(JSON.parse(deletion.changes), 'days_left'), false);
        t.assert.strictEqual(Object.hasOwn(JSON.parse(deletion.changes), 'status'), false);
      }
      for (const call of [() => module.update(db, row.id, {}, users.owner), () => module.remove(db, row.id, users.owner)]) {
        await t.assert.rejects(call, { status: 404, code: module.missing });
      }
      for (const method of ['PATCH', 'DELETE']) {
        const result = await api(`/api/${module.path}/${row.id}`, { method, cookie: cookies.owner, ...(method === 'PATCH' ? { body: {} } : {}) });
        t.assert.strictEqual(result.status, 404);
        t.assert.strictEqual(result.body.code, module.missing);
      }
      t.assert.strictEqual((await events(f.site, module, row)).length, 5);
      t.assert.strictEqual(updated.notes, null);
    });

    await t.test(`${module.type}: audit failure rolls back create, update and delete`, async t => {
      const f = await fixture(), row = await f.create(module);
      const baseline = plain(await db.get(`SELECT * FROM ${module.table} WHERE id = ?`, row.id));
      const auditBefore = plain(await events(f.site, module, row));
      const failing = { transaction: fn => db.transaction(tx => fn({ ...tx, run: async (sql, ...values) => {
        if (/^INSERT INTO audit_events/.test(sql)) throw new Error('Synthetic audit append failure');
        return await tx.run(sql, ...values);
      } })) };
      for (const call of [
        () => module.create(failing, { siteId: f.site.id, ...module.input(baseline.employee_id), notes: 'Synthetic note' }, users.editor),
        () => module.update(failing, row.id, module.patch, users.owner),
        () => module.remove(failing, row.id, users.editor),
      ]) {
        await t.assert.rejects(call, /Synthetic audit append failure/);
        t.assert.deepStrictEqual(plain(await db.all(`SELECT * FROM ${module.table} WHERE site_id = ?`, f.site.id)), [baseline]);
        t.assert.deepStrictEqual(plain(await events(f.site, module, row)), auditBefore);
      }
    });

    await t.test(`${module.type}: rejected writes leave audit unchanged and existing roles remain in force`, async t => {
      const f = await fixture(), row = await f.create(module);
      const auditBefore = plain(await events(f.site, module, row));
      const deniedRoles = module.type === 'tool' ? ['viewer'] : ['viewer', 'verifier'];
      for (const role of deniedRoles) {
        for (const call of [() => f.create(module, users[role]), () => module.update(db, row.id, module.patch, users[role]), () => module.remove(db, row.id, users[role])]) {
          await t.assert.rejects(call, { status: 403 });
        }
      }
      await t.assert.rejects(() => module.update(db, row.id, { name: '', severity: 'unknown' }, users.owner), { status: 400 });
      t.assert.deepStrictEqual(plain(await events(f.site, module, row)), auditBefore);
      if (module.type === 'tool') {
        await module.update(db, row.id, { notes: 'Synthetic verification' }, users.verifier);
        t.assert.strictEqual((await events(f.site, module, row)).find(event => event.action === 'update').actor, users.verifier.id);
      }
    });
  }

  await t.test('actor name is resolved at read time and remains null after the user is deleted', async t => {
    const f = await fixture();
    const actor = { id: randomUUID(), name: 'Synthetic temporary editor' };
    await db.run(`INSERT INTO users (id, email, name, password_hash, password_algo, created_at)
      SELECT ?, ?, ?, password_hash, password_algo, created_at FROM users WHERE id = ?`,
    actor.id, `${actor.id}@example.invalid`, actor.name, users.editor.id);
    await db.run('INSERT INTO site_members VALUES (?, ?, ?)', f.site.id, actor.id, 'editor');
    const row = await f.create(modules[2], actor);
    t.assert.strictEqual((await events(f.site, modules[2], row))[0].actor_name, actor.name);
    await db.run('UPDATE users SET name = ? WHERE id = ?', 'Synthetic renamed editor', actor.id);
    t.assert.strictEqual((await events(f.site, modules[2], row))[0].actor_name, 'Synthetic renamed editor');
    await db.run('DELETE FROM site_members WHERE user_id = ?', actor.id);
    await db.run('DELETE FROM users WHERE id = ?', actor.id);
    const result = await events(f.site, modules[2], row);
    t.assert.strictEqual(result.length, 1);
    t.assert.strictEqual(result[0].actor, actor.id);
    t.assert.strictEqual(result[0].actor_name, null);
    t.assert.strictEqual(await countAuditEvents(db, { siteId: f.site.id }, users.owner), 1);
    const response = await api(`/api/audit-events?site_id=${f.site.id}&entity_type=tool`, { cookie: cookies.verifier });
    t.assert.strictEqual(response.status, 200);
    t.assert.strictEqual(response.body[0].actor_name, null);
  });

  await t.test('site/entity/id filters, ordering, standard pagination, roles, isolation and no module gate', async t => {
    const f = await fixture(), other = await fixture(['viewer']);
    const rows = [];
    for (const module of modules) {
      const row = await f.create(module);
      rows.push(row);
      await module.update(db, row.id, module.patch, users.owner);
      await saveModuleAccess(db, { siteId: f.site.id, memberId: users.verifier.id, module: module.module, allowed: false }, users.owner);
    }
    // The site owner is deliberately a different synthetic account.
    await db.run("UPDATE site_members SET role = 'owner' WHERE site_id = ? AND user_id = ?", other.site.id, users.viewer.id);
    const foreign = await createTool(db, { siteId: other.site.id, name: 'Synthetic isolated tool' }, users.viewer);
    const path = `/api/audit-events?site_id=${f.site.id}`;
    const all = await api(path, { cookie: cookies.verifier });
    t.assert.strictEqual(all.status, 200);
    t.assert.strictEqual(all.headers['x-total-count'], '6');
    t.assert.strictEqual(all.headers['x-limit'], '50');
    t.assert.strictEqual(all.headers['x-offset'], '0');
    t.assert.strictEqual(all.body.length, 6);
    t.assert.ok(all.body.every(event => event.site_id === f.site.id && typeof event.changes === 'string'));
    t.assert.ok(all.body.every(event => event.actor_name === Object.values(users).find(user => user.id === event.actor).name));
    const compare = (a, b) => a.at === b.at ? (a.id < b.id ? 1 : a.id > b.id ? -1 : 0) : a.at < b.at ? 1 : -1;
    t.assert.deepStrictEqual(all.body, [...all.body].sort(compare));
    for (let index = 0; index < modules.length; index++) {
      const filtered = await api(`${path}&entity_type=${modules[index].type}&entity_id=${rows[index].id.toUpperCase()}`, { cookie: cookies.owner });
      t.assert.strictEqual(filtered.status, 200);
      t.assert.strictEqual(filtered.headers['x-total-count'], '2');
      t.assert.ok(filtered.body.every(event => event.entity_type === modules[index].type && event.entity_id === rows[index].id));
      const typeOnly = await api(`${path}&entity_type=${modules[index].type}`, { cookie: cookies.owner });
      const idOnly = await api(`${path}&entity_id=${rows[index].id}`, { cookie: cookies.owner });
      t.assert.deepStrictEqual(typeOnly.body, filtered.body);
      t.assert.deepStrictEqual(idOnly.body, filtered.body);
    }
    const page = await api(`${path}&limit=2&offset=1`, { cookie: cookies.owner });
    t.assert.strictEqual(page.headers['x-total-count'], '6');
    t.assert.strictEqual(page.headers['x-limit'], '2');
    t.assert.strictEqual(page.headers['x-offset'], '1');
    t.assert.deepStrictEqual(page.body, all.body.slice(1, 3));
    const empty = await api(`${path}&offset=100`, { cookie: cookies.owner });
    t.assert.deepStrictEqual(empty.body, []);
    t.assert.strictEqual(empty.headers['x-total-count'], '6');
    const foreignId = await api(`${path}&entity_id=${foreign.id}`, { cookie: cookies.owner });
    t.assert.deepStrictEqual(foreignId.body, []);
    t.assert.strictEqual(foreignId.headers['x-total-count'], '0');
    for (const role of ['editor', 'viewer']) t.assert.strictEqual((await api(path, { cookie: cookies[role] })).status, 403);
    for (const read of [listAuditEvents, countAuditEvents]) {
      // No membership on the other site (F-22): the answer is the one for a site that does not exist.
      await t.assert.rejects(() => read(db, { siteId: other.site.id }, users.owner), { status: 404, code: 'SITE_NOT_FOUND' });
      await t.assert.rejects(() => read(db, { siteId: f.site.id }, null), { status: 401 });
    }
    t.assert.strictEqual((await api(`/api/audit-events?site_id=${other.site.id}`, { cookie: cookies.owner })).status, 404);
    t.assert.strictEqual((await api(path)).status, 401);
    for (const query of ['entity_type=unknown', 'entity_id=bad', 'limit=0', 'limit=201', 'limit=1.5', 'offset=-1', 'offset=bad']) {
      t.assert.strictEqual((await api(`${path}&${query}`, { cookie: cookies.owner })).status, 400);
    }
    for (const suffix of ['', '?site_id=bad']) t.assert.strictEqual((await api(`/api/audit-events${suffix}`, { cookie: cookies.owner })).status, 400);
    t.assert.strictEqual((await api(`/api/audit-events?site_id=${randomUUID()}`, { cookie: cookies.owner })).status, 404);
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
      for (const url of ['/api/audit-events', `/api/audit-events/${all.body[0].id}`]) {
        t.assert.strictEqual((await api(url, { method, cookie: cookies.owner, body: {} })).status, 404);
      }
    }
    t.assert.strictEqual(await countAuditEvents(db, { siteId: f.site.id }, users.owner), 6);
  });

  await t.test('concurrent writers preserve a continuous diff chain and deleted rows cannot be resurrected', async t => {
    for (const module of modules) {
      const f = await fixture(), row = await f.create(module);
      // F-24: hse_event notes are minimized out of the audit diff, so the
      // chain is exercised on the non-sensitive event_no instead.
      const chainField = module.type === 'hse_event' ? 'event_no' : 'notes';
      const chainPatches = module.type === 'hse_event'
        ? [{ event_no: 'SYN-CONCURRENT-B' }, { event_no: 'SYN-CONCURRENT-C' }]
        : [{ notes: 'Synthetic note B' }, { notes: 'Synthetic note C' }];
      await Promise.all([
        module.update(db, row.id, chainPatches[0], users.editor),
        module.update(db, row.id, chainPatches[1], users.owner),
      ]);
      const audit = await events(f.site, module, row);
      const diffs = audit.filter(event => event.action === 'update').map(event => JSON.parse(event.changes)[chainField]);
      t.assert.strictEqual(diffs.length, 2);
      const first = diffs.find(diff => diff.from === (module.type === 'hse_event' ? null : 'Synthetic note'));
      t.assert.ok(first);
      const second = diffs.find(diff => diff.from === first.to);
      t.assert.ok(second);
      t.assert.notStrictEqual(first.to, second.to);
      await module.remove(db, row.id, users.owner);
      await t.assert.rejects(() => module.update(db, row.id, { notes: 'Synthetic replacement' }, users.editor), { status: 404 });
      t.assert.strictEqual((await events(f.site, module, row)).length, 4);
    }
  });

});

for (const driver of ['sqlite', 'pg']) test(`Audit migration upgrades populated 024 and restarts safely: ${driver}`, async t => {
  const db = await database(t, driver, false);
  await db.exec('CREATE TABLE schema_migrations (version TEXT PRIMARY KEY, applied_at TEXT NOT NULL)');
  const directory = new URL(`../server/migrations/${driver}/`, import.meta.url);
  const files = (await readdir(directory)).filter(file => /^\d{3}_.*\.sql$/.test(file) && file < '025').sort();
  for (const file of files) {
    await applyMigration(db, file, { driver });
    await db.run('INSERT INTO schema_migrations VALUES (?, ?)', file.slice(0, 3), new Date().toISOString());
  }
  const site = { id: randomUUID() };
  await db.run('INSERT INTO sites (id, code, name, created_at) VALUES (?, ?, ?, ?)', site.id, randomUUID(), 'Synthetic legacy site', new Date().toISOString());
  const employeeId = randomUUID(), at = '2026-11-01T00:00:00.000Z';
  await db.run('INSERT INTO employees (id, site_id, employee_no, created_at) VALUES (?, ?, ?, ?)', employeeId, site.id, 'SYNTHETIC-LEGACY', at);
  const ids = modules.map(() => randomUUID());
  await db.run(`INSERT INTO hse_events (id, site_id, type, severity, occurred_on, created_at, updated_at)
    VALUES (?, ?, 'observation', 'low', '2026-11-01', ?, ?)`, ids[0], site.id, at, at);
  await db.run(`INSERT INTO employee_certifications (id, site_id, employee_id, category, name, created_at, updated_at)
    VALUES (?, ?, ?, 'training', 'Synthetic legacy training', ?, ?)`, ids[1], site.id, employeeId, at, at);
  await db.run(`INSERT INTO tools (id, site_id, name, status, created_at, updated_at)
    VALUES (?, ?, 'Synthetic legacy tool', 'available', ?, ?)`, ids[2], site.id, at, at);
  const before = await Promise.all(modules.map(module => db.get(`SELECT * FROM ${module.table}`)));
  await assertUpgrade(db, { driver, first: '025' });
  for (let index = 0; index < modules.length; index++) {
    t.assert.deepStrictEqual(plain(await db.get(`SELECT * FROM ${modules[index].table}`)), plain({ ...before[index], deleted_at: null }));
  }
  t.assert.deepStrictEqual(await db.all('SELECT * FROM audit_events'), []);
  t.assert.strictEqual(await migrate(db, { driver }), 0);
  const { users } = await authFixture(db, site);
  for (let index = 0; index < modules.length; index++) {
    await modules[index].remove(db, ids[index], users.owner);
    t.assert.strictEqual((await listAuditEvents(db, { siteId: site.id, entityId: ids[index] }, users.owner))[0].action, 'delete');
  }
  t.assert.strictEqual(await migrate(db, { driver }), 0);
  t.assert.strictEqual(await countAuditEvents(db, { siteId: site.id }, users.owner), 3);
});

for (const driver of ['sqlite', 'pg']) test(`026 changes only the audit action constraint and preserves populated history: ${driver}`, async t => {
  const db = await database(t, driver, false);
  const directory = new URL(`../server/migrations/${driver}/`, import.meta.url);
  const files = (await readdir(directory)).filter(file => /^\d{3}_.*\.sql$/.test(file) && file < '026').sort();
  for (const file of files) await db.transaction(tx => applyMigration(tx, file, { driver }));
  const site = { id: randomUUID() };
  await db.run('INSERT INTO sites (id, code, name, created_at) VALUES (?, ?, ?, ?)', site.id, 'SYNTHETIC-026', 'Synthetic migration site', new Date().toISOString());
  const actor = randomUUID(), entity = randomUUID(), at = '2026-11-01T00:00:00.000Z';
  const insert = action => db.run(`INSERT INTO audit_events (id, site_id, entity_type, entity_id, action, at, actor, changes)
    VALUES (?, ?, 'hse_event', ?, ?, ?, ?, ?)`, randomUUID(), site.id, entity, action, at, actor, '{}');
  for (const action of ['create', 'update', 'delete']) await insert(action);
  await t.assert.rejects(() => insert('read'), /check/i);
  const before = await db.all('SELECT * FROM audit_events ORDER BY id');
  const columns = () => driver === 'sqlite' ? db.all('PRAGMA table_info(audit_events)')
    : db.all("SELECT column_name, data_type, is_nullable FROM information_schema.columns WHERE table_name = 'audit_events' ORDER BY ordinal_position");
  const indexes = () => driver === 'sqlite' ? db.all("SELECT name, sql FROM sqlite_master WHERE type = 'index' AND tbl_name = 'audit_events' ORDER BY name")
    : db.all("SELECT indexname, indexdef FROM pg_indexes WHERE tablename = 'audit_events' ORDER BY indexname");
  const oldColumns = await columns(), oldIndexes = await indexes();
  await db.transaction(tx => applyMigration(tx, '026_audit_reads.sql', { driver }));
  t.assert.deepStrictEqual(await db.all('SELECT * FROM audit_events ORDER BY id'), before);
  t.assert.deepStrictEqual(await columns(), oldColumns);
  t.assert.deepStrictEqual(await indexes(), oldIndexes);
  await insert('read');
  t.assert.strictEqual(Number((await db.get("SELECT COUNT(*) AS n FROM audit_events WHERE action = 'read'")).n), 1);
  await t.assert.rejects(() => insert('invented'), /check/i);
  await t.assert.rejects(() => db.run("UPDATE audit_events SET entity_type = 'invented'"), /check/i);
  await t.assert.rejects(() => db.run('UPDATE audit_events SET site_id = ?', randomUUID()), /foreign key/i);
});
