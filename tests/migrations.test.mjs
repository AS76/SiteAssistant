import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { cp, mkdir, mkdtemp, rm, writeFile, appendFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { SqliteStorage } from '../server/storage/sqlite.mjs';
import { translatePlaceholders } from '../server/storage/pg.mjs';
import { openDb, closeDb } from '../server/db.mjs';
import { applyMigration, migrate } from '../server/migrations/index.mjs';
import { isPg, openTestDb } from './helpers/db.mjs';

import { assertSequence, assertUpgrade, observeMigrations, registry, verifyManifest, versions } from './helpers/migrations.mjs';
import { buildManifest, fixtureRoot, migrationRoot } from './helpers/migration-manifest.mjs';
import { assertCatalog, assertPg16, catalog, logicalCatalog, readSnapshot } from './helpers/migration-schema.mjs';
import { assertManifestPrefix, assertSnapshotWithoutTail, migrationBase } from './helpers/migration-base.mjs';

const base = migrationBase();

async function migrateAndCheckCatalog(db, driver, engine, { exact = true } = {}) {
  const baseline = await base?.snapshot(engine);
  let checkedBoundary = false;
  await assertUpgrade(db, { driver, async afterCommit(version) {
    if (baseline && version === base.boundary) {
      assertCatalog(await catalog(db, driver), baseline, `${engine} catalog at base migration ${version}`);
      checkedBoundary = true;
    }
  } });
  if (baseline && !checkedBoundary) throw new Error(`Missing catalog checkpoint at ${base.boundary}`);
  const actual = await catalog(db, driver);
  if (exact) assertCatalog(actual, await readSnapshot(engine), `${engine} final catalog`);
  return actual;
}

async function temporarySqlite(t) {
  const directory = await mkdtemp(join(tmpdir(), 'siteassistant-migrations-'));
  const path = join(directory, 'test.db');
  const db = new SqliteStorage(path);
  t.after(async () => { await db.close(); await rm(directory, { recursive: true, force: true }); });
  return { db, path };
}

async function assertMigrations(t, db, driver) {
  const before = await db.all('SELECT * FROM schema_migrations ORDER BY version');
  t.assert.deepStrictEqual(before.map(row => row.version), versions);
  for (const row of before) t.assert.ok(Number.isFinite(Date.parse(row.applied_at)));
  for (const table of ['sites', 'tasks', 'task_events', 'diary', 'idempotency_keys', 'users', 'sessions', 'password_resets', 'invitations', 'site_members', 'attachments', 'project_structure', 'wbs_import_sources', 'employees', 'work_days', 'hr_import_sources', 'site_progress_items', 'site_progress_import_sources', 'deviations', 'deviation_links', 'deviation_import_sources', 'deviation_exports', 'deviation_export_rows', 'deviation_events', 'deviation_due_history', 'time_bookings', 'cost_impacts', 'cost_impact_deviations', 'planning_import_runs', 'planning_import_keys', 'view_settings', 'tools', 'employee_certifications', 'import_mappings', 'dashboard_layouts', 'member_module_access', 'hse_events', 'purchase_orders', 'purchase_order_items', 'packages', 'package_items', 'shipments', 'shipment_packages', 'shipment_receipts', 'assistant_usage', 'site_assistant_authorizations', 'site_assistant_authorization_history', 'demo_seed_records', 'demo_seed_environment', 'site_role_assignments', 'site_permission_overrides', 'authorization_shadow_events', 'documents', 'document_revisions', 'document_revision_events', 'document_events', 'quality_ncr_counters', 'quality_ncrs', 'quality_ncr_responses', 'quality_ncr_events', 'quality_wir_counters', 'quality_wirs', 'quality_wir_events', 'itp_points', 'itp_point_events', 'punch_items', 'punch_item_events', 'privacy_notice_versions', 'privacy_notice_acknowledgements', 'privacy_consent_events']) {
    t.assert.deepStrictEqual(await db.all(`SELECT * FROM ${table}`), []);
  }
  for (const entity of ['people', 'companies', 'teams', 'affiliations', 'company_roles', 'team_memberships',
    'account_links', 'authority_roles', 'authority_delegations', 'authority_snapshots', 'history']) {
    t.assert.deepStrictEqual(await db.all(`SELECT * FROM registry_${entity}`), []);
  }
  for (const table of ['reconciliation_adoptions', 'reconciliation_batches', 'reconciliation_items', 'tool_company_links',
    'task_assignment_links', 'deviation_registry_links', 'deviation_registry_source_revisions', 'task_locations', 'asset_replacements',
    'attachment_locations', 'wbs_place_links', 'inspection_findings', 'handover_attestation_requirements', 'handover_attestations', 'release_decisions', 'handover_execution_links', 'hse_inspection_links', 'workforce_person_links', 'workforce_source_versions', 'workforce_company_links', 'workforce_team_links', 'client_message_state_events', 'site_member_workforce_links']) {
    t.assert.deepStrictEqual(await db.all(`SELECT * FROM ${table}`), []);
  }
  const committed = [];
  t.assert.strictEqual(await migrate(observeMigrations(db, committed), { driver, demoSandbox: false }), 0);
  assertSequence(committed, []);
  t.assert.deepStrictEqual(await db.all('SELECT * FROM schema_migrations ORDER BY version'), before);
}

test('migrations initialize an empty temporary SQLite file and reopening is a no-op', async t => {
  const { db, path } = await temporarySqlite(t);
  const expected = await migrateAndCheckCatalog(db, 'sqlite', 'sqlite');
  await assertMigrations(t, db, 'sqlite');
  const reopened = await openDb(path, { driver: 'sqlite' });
  try { await assertMigrations(t, reopened, 'sqlite'); }
  finally { await closeDb(reopened); }
  const ordinary = await openDb(':memory:', { driver: 'sqlite' });
  try { assertCatalog(await catalog(ordinary, 'sqlite'), expected, 'SQLite openDb catalog'); }
  finally { await closeDb(ordinary); }
});

test('migrations adopt populated SQLite databases without changing existing records', async t => {
  const { db } = await temporarySqlite(t);
  await db.exec(await readFile(new URL('../server/migrations/sqlite/001_init.sql', import.meta.url), 'utf8'));
  await db.run(`INSERT INTO sites (id, code, name, created_at) VALUES (?, ?, ?, ?)`,
    'example-site', 'EXAMPLE', 'Example site', '2026-01-01T00:00:00.000Z');
  await db.run(`INSERT INTO diary (id, site_id, operational_date, shift, plan, created_at)
    VALUES (?, ?, ?, ?, ?, ?)`, 'example-diary', 'example-site', '2026-01-01', 'night',
    'Example plan', '2026-01-02T03:00:00.000Z');
  const before = await db.all('SELECT * FROM sites');
  const diaryBefore = await db.get('SELECT * FROM diary');
  await assertUpgrade(db, { driver: 'sqlite' });
  t.assert.deepStrictEqual((await db.all('SELECT * FROM sites')).map(row => ({ ...row })),
    before.map(row => ({ ...row, jurisdiction: 'IT', time_zone: 'Europe/Rome', day_cutoff_time: '06:00',
      assistant_enabled: 0, assistant_timeout_ms: 20000, demo_sandbox: 0, jurisdiction_code: null, content_language: null,
      module_preset: 'standard', certification_reminder_days: 5, deviation_due_days: 7 })));
  t.assert.deepStrictEqual({ ...await db.get('SELECT * FROM diary') }, {
    ...diaryBefore, time_zone: 'Europe/Rome', day_cutoff_time: '06:00',
    author_id: null, recording_motivation: null, recorded_late: 0, updated_at: null, updated_by: null,
  });
  t.assert.deepStrictEqual((await db.all('SELECT version FROM schema_migrations ORDER BY version')).map(row => row.version), versions);
});

test('a failed migration rolls back its DDL and version, and can be retried', async t => {
  const { db } = await temporarySqlite(t);
  const failing = {
    exec: sql => db.exec(sql),
    transaction: fn => db.transaction(tx => fn({
      ...tx,
      exec: sql => tx.exec(`${sql}\nINVALID SQL;`),
    })),
  };
  const committed = [];
  await t.assert.rejects(() => migrate(observeMigrations(failing, committed), { driver: 'sqlite', demoSandbox: false }), /syntax/i);
  assertSequence(committed, []);
  t.assert.deepStrictEqual(await db.all('SELECT * FROM schema_migrations'), []);
  t.assert.strictEqual(await db.get("SELECT name FROM sqlite_master WHERE name = 'sites'"), undefined);
  await assertUpgrade(db, { driver: 'sqlite' });
  await assertMigrations(t, db, 'sqlite');
});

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
  const db = { ...adapt(pg), transaction: fn => pg.transaction(tx => fn(adapt(tx))) };
  return { db, pg };
}

test('PostgreSQL migrations initialize an empty PGlite schema and repeat without changes', async t => {
  const { db, pg } = await temporaryPGlite(t);
  await assertUpgrade(db, { driver: 'pg' });
  const sqlite = await readSnapshot('sqlite');
  const actual = await catalog(db, 'pg');
  assertCatalog(logicalCatalog(actual), logicalCatalog(sqlite), 'SQLite/PGlite logical schema');
  const pg16 = await readSnapshot('pg16');
  // PGlite catalogs NOT NULL constraints separately. The column entries already compare nullability.
  const inspectionSchema = snapshot => Object.fromEntries(Object.entries(snapshot).filter(([key]) =>
    ['table inspection_findings', 'table hse_inspections'].includes(key) || key.startsWith('index inspection_findings_') ||
    ((key.startsWith('constraint inspection_findings.') || key.startsWith('constraint hse_inspections.')) &&
      !key.endsWith('_not_null')) ||
    key === 'constraint audit_events.audit_events_entity_type_check'));
  assertCatalog(inspectionSchema(actual), inspectionSchema(pg16), 'PGlite inspection and findings schema');
  await assertMigrations(t, db, 'pg');
  t.assert.strictEqual((await pg.query("SELECT table_schema FROM information_schema.tables WHERE table_name = 'schema_migrations'")).rows[0].table_schema, 'migration_test');
});

for (const [driver, open] of [['sqlite', temporarySqlite], ['pg', temporaryPGlite]]) {
  test(`${driver} 060 through 114 append one migration each and preserve existing records`, async t => {
    const { db } = await open(t);
    const site = randomUUID(), tool = randomUUID(), task = randomUUID(), deviation = randomUUID(), asset = randomUUID(), attachment = randomUUID();
    const author = randomUUID(), message = randomUUID();
    const at = '2026-01-01T00:00:00.000Z';
    let toolBefore, taskBefore, deviationBefore, assetBefore, attachmentBefore, auditBefore, messageBefore;
    const audit = randomUUID();
    const committed = [];
    const observed = observeMigrations(db, committed, async version => {
      if (version === '059') {
        await db.run('INSERT INTO sites (id, code, name, created_at) VALUES (?, ?, ?, ?)', site, 'EXAMPLE', 'Example site', at);
        await db.run(`INSERT INTO tools (id, site_id, name, company, status, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?)`, tool, site, 'Synthetic drill', 'Original  label', 'maintenance', at, at);
        toolBefore = await db.get('SELECT * FROM tools WHERE id = ?', tool);
      }
      if (version === '060') {
        await db.run(`INSERT INTO tasks (id, site_id, title, executor, verifier, area, status, created_at)
          VALUES (?, ?, ?, ?, ?, ?, 'todo', ?)`, task, site, 'Synthetic task', 'Original  crew', 'Original reviewer', 'Original  area', at);
        taskBefore = await db.get('SELECT * FROM tasks WHERE id = ?', task);
      }
      if (version === '061') {
        await db.run(`INSERT INTO deviations (id, site_id, title, author, assigned_to, causing_company, attribution_state, created_at)
          VALUES (?, ?, ?, ?, ?, ?, 'disputed', ?)`,
        deviation, site, 'Synthetic deviation', 'Original  author', 'Original  crew', 'Original  company', at);
        deviationBefore = await db.get('SELECT * FROM deviations WHERE id = ?', deviation);
      }
      if (version === '063') {
        await db.run(`INSERT INTO assets (id, site_id, tag, name, category, status, serial_number, created_at, updated_at)
          VALUES (?, ?, ?, ?, 'pump', 'replaced', ?, ?, ?)`, asset, site, 'SYN-LEGACY', 'Synthetic asset', 'SERIAL-LEGACY', at, at);
        assetBefore = await db.get('SELECT * FROM assets WHERE id = ?', asset);
      }
      if (version === '065') {
        await db.run(`INSERT INTO attachments (id, site_id, entity_type, entity_id, filename, mime, size,
          content_sha256, storage_locator, created_at) VALUES (?, ?, 'task', ?, 'synthetic.pdf', 'application/pdf', 8, ?, ?, ?)`,
        attachment, site, task, '0'.repeat(64), 'synthetic/object/v1', at);
        attachmentBefore = await db.get('SELECT * FROM attachments WHERE id = ?', attachment);
      }
      if (version === '066') {
        await db.run(`INSERT INTO audit_events (id, site_id, entity_type, entity_id, action, at, actor, changes)
          VALUES (?, ?, 'asset', ?, 'create', ?, ?, '{}')`, audit, site, asset, at, randomUUID());
        auditBefore = await db.get('SELECT * FROM audit_events WHERE id = ?', audit);
      }
      if (version === '098') {
        await db.run(`INSERT INTO users (id, email, name, password_hash, password_algo, created_at)
          VALUES (?, ?, 'Synthetic message author', 'synthetic', 'scrypt', ?)`,
        author, 'message-author@example.invalid', at);
        await db.run(`INSERT INTO client_messages
          (id, site_id, subject, body, locale, activity_ref, created_by, created_at, updated_at, version)
          VALUES (?, ?, 'Synthetic message', 'Synthetic body', 'it', NULL, ?, ?, ?, 0)`, message, site, author, at, at);
        messageBefore = await db.get('SELECT * FROM client_messages WHERE id = ?', message);
      }
    });
    t.assert.strictEqual(await migrate(observed, { driver, demoSandbox: false }), versions.length);
    const index = committed.indexOf('059');
    t.assert.ok(index >= 0);
    t.assert.deepStrictEqual(committed.slice(index + 1),
      ['060', '061', '062', '063', '064', '065', '066', '067', '068', '069', '070', '071', '072', '073', '074', '075', '076', '077', '078', '079', '080', '081', '082', '083', '084', '085', '086', '087', '088', '089', '090', '091', '093', '094', '095', '096', '097', '098', '099', '100', '101', '102', '103', '104', '105', '106', '107', '108', '109', '110', '111', '112', '113', '114', '115', '116', '117', '118', '119', '120', '121', '122', '123', '124', '125', '126', '127', '128']);
    t.assert.deepStrictEqual({ ...await db.get('SELECT * FROM tools WHERE id = ?', tool) }, { ...toolBefore });
    t.assert.deepStrictEqual({ ...await db.get('SELECT * FROM tasks WHERE id = ?', task) }, { ...taskBefore });
    t.assert.strictEqual(taskBefore.company, null);
    t.assert.deepStrictEqual({ ...await db.get('SELECT * FROM deviations WHERE id = ?', deviation) },
      { ...deviationBefore, workflow_status: null, declared_completed_date: null, due_date_day: null, internal_closed_date: null });
    t.assert.strictEqual(deviationBefore.resolving_company, null);
    t.assert.deepStrictEqual(await db.all('SELECT * FROM tool_reconciliation_revisions'), []);
    t.assert.deepStrictEqual(await db.all('SELECT * FROM tool_company_links'), []);
    t.assert.deepStrictEqual(await db.all('SELECT * FROM task_assignment_links'), []);
    t.assert.deepStrictEqual(await db.all('SELECT * FROM deviation_registry_links'), []);
    t.assert.deepStrictEqual(await db.all('SELECT * FROM deviation_registry_source_revisions'), []);
    t.assert.deepStrictEqual(await db.all('SELECT * FROM task_locations'), []);
    t.assert.deepStrictEqual({ ...await db.get('SELECT * FROM assets WHERE id = ?', asset) }, { ...assetBefore, revision: 1 });
    t.assert.deepStrictEqual(await db.all('SELECT * FROM asset_replacements'), []);
    t.assert.deepStrictEqual({ ...await db.get('SELECT * FROM attachments WHERE id = ?', attachment) },
      { ...attachmentBefore, provenance_source: null, provenance_reason: null });
    t.assert.deepStrictEqual(await db.all('SELECT * FROM attachment_locations'), []);
    t.assert.deepStrictEqual(await db.all('SELECT * FROM wbs_place_links'), []);
    t.assert.deepStrictEqual({ ...await db.get('SELECT * FROM audit_events WHERE id = ?', audit) }, { ...auditBefore });
    t.assert.deepStrictEqual({ ...await db.get('SELECT * FROM client_messages WHERE id = ?', message) },
      {
        ...messageBefore, state: 'draft', approved_at: null, approved_by: null,
        sent_at: null, sent_by: null, delivery_state: 'unsent',
      });
    t.assert.strictEqual(await migrate(db, { driver, demoSandbox: false }), 0);
  });

  test(`${driver} 102 rebuilds attachments with inbound references intact and admits client messages`, async t => {
    const { db } = await open(t);
    const site = randomUUID(), user = randomUUID(), task = randomUUID(), asset = randomUUID();
    const attachment = randomUUID(), location = randomUUID(), message = randomUUID(), messageAttachment = randomUUID();
    const at = '2026-01-01T00:00:00.000Z';
    let before;
    const committed = [];
    await migrate(observeMigrations(db, committed, async version => {
      if (version !== '101') return;
      await db.run('INSERT INTO sites (id, code, name, created_at) VALUES (?, ?, ?, ?)',
        site, 'MESSAGEATT', 'Message attachments', at);
      await db.run(`INSERT INTO users (id, email, name, password_hash, password_algo, created_at)
        VALUES (?, ?, 'Synthetic user', 'synthetic', 'scrypt', ?)`,
      user, 'message-attachments@example.invalid', at);
      await db.run(`INSERT INTO assets (id, site_id, tag, name, category, status, serial_number, created_at, updated_at)
        VALUES (?, ?, 'SYN-ATT', 'Synthetic asset', 'pump', 'planned', 'SERIAL-ATT', ?, ?)`, asset, site, at, at);
      await db.run(`INSERT INTO tasks (id, site_id, title, executor, verifier, area, status, created_at)
        VALUES (?, ?, 'Synthetic task', 'Example crew', 'Example reviewer', 'Example area', 'todo', ?)`,
      task, site, at);
      await db.run(`INSERT INTO attachments (id, site_id, entity_type, entity_id, filename, mime, size,
        content_sha256, storage_locator, created_at)
        VALUES (?, ?, 'task', ?, 'synthetic.pdf', 'application/pdf', 8, ?, 'synthetic/object/v1', ?)`,
      attachment, site, task, '0'.repeat(64), at);
      await db.run('UPDATE tasks SET acceptance_document_id = ? WHERE id = ?', attachment, task);
      await db.run(`INSERT INTO attachment_locations (id, site_id, attachment_id, version, source, asset_id,
        recorded_path, linked_at, linked_by) VALUES (?, ?, ?, 1, 'attachment', ?, 'Example / asset', ?, ?)`,
      location, site, attachment, asset, at, user);
      before = {
        attachment: await db.get('SELECT * FROM attachments WHERE id = ?', attachment),
        accepted: await db.get('SELECT acceptance_document_id FROM tasks WHERE id = ?', task),
        location: await db.get('SELECT * FROM attachment_locations WHERE id = ?', location),
      };
    }), { driver, demoSandbox: false });
    t.assert.ok(committed.includes('102'));
    // The rebuild kept the referencing rows and their targets.
    t.assert.deepStrictEqual({ ...await db.get('SELECT * FROM attachments WHERE id = ?', attachment) },
      { ...before.attachment });
    t.assert.deepStrictEqual({ ...await db.get('SELECT acceptance_document_id FROM tasks WHERE id = ?', task) },
      { ...before.accepted });
    t.assert.deepStrictEqual({ ...await db.get('SELECT * FROM attachment_locations WHERE id = ?', location) },
      { ...before.location });
    if (driver === 'sqlite') {
      t.assert.deepStrictEqual(await db.all('PRAGMA foreign_key_check'), []);
    }
    // The new entity type is admitted, the old ones still are, and the database
    // still refuses an unknown type.
    await db.run(`INSERT INTO attachments (id, site_id, entity_type, entity_id, filename, mime, size,
      content_sha256, storage_locator, created_at)
      VALUES (?, ?, 'client_message', ?, 'message.pdf', 'application/pdf', 1, ?, 'synthetic/message/v1', ?)`,
    messageAttachment, site, message, '1'.repeat(64), at);
    await t.assert.rejects(() => db.run(`INSERT INTO attachments (id, site_id, entity_type, entity_id, filename, mime, size,
      content_sha256, storage_locator, created_at)
      VALUES (?, ?, 'unknown_entity', ?, 'bad.pdf', 'application/pdf', 1, ?, 'synthetic/bad/v1', ?)`,
    randomUUID(), site, randomUUID(), '2'.repeat(64), at), /check/i);
    // One document per message is a database rule as well as a module rule.
    await t.assert.rejects(() => db.run(`INSERT INTO attachments (id, site_id, entity_type, entity_id, filename, mime, size,
      content_sha256, storage_locator, created_at)
      VALUES (?, ?, 'client_message', ?, 'second.pdf', 'application/pdf', 1, ?, 'synthetic/second/v1', ?)`,
    randomUUID(), site, message, '3'.repeat(64), at), /unique|duplicate/i);
    // Inbound references are still enforced after the rebuild.
    await t.assert.rejects(() => db.run(`INSERT INTO attachment_locations (id, site_id, attachment_id, version,
      source, asset_id, recorded_path, linked_at, linked_by)
      VALUES (?, ?, ?, 1, 'attachment', ?, 'Example / asset', ?, ?)`,
    randomUUID(), site, randomUUID(), asset, at, user), /foreign key/i);
  });

  test(`${driver} 114 excludes new medical certifications and preserves existing legacy rows`, async t => {
    const { db } = await open(t);
    const at = '2026-01-01T00:00:00.000Z';
    const site = randomUUID(), employee = randomUUID(), legacy = randomUUID();
    await migrate(observeMigrations(db, [], async version => {
      if (version !== '113') return;
      await db.run('INSERT INTO sites (id, code, name, created_at) VALUES (?, ?, ?, ?)',
        site, 'MEDICAL-114', 'Legacy medical site', at);
      await db.run(`INSERT INTO employees (id, site_id, employee_no, first_name, last_name, created_at)
        VALUES (?, ?, 'SYN-114', 'Synthetic', 'Worker', ?)`, employee, site, at);
      await db.run(`INSERT INTO employee_certifications
        (id, site_id, employee_id, category, name, created_at, updated_at)
        VALUES (?, ?, ?, 'medical', 'Legacy fitness check', ?, ?)`, legacy, site, employee, at, at);
    }), { driver, demoSandbox: false });

    // The pre-existing row survives the migration unchanged (timestamps are
    // driver-shaped, so they stay out of the comparison).
    t.assert.deepStrictEqual({ ...await db.get(`SELECT id, site_id, employee_id, category, name, issuer, issued_on,
        expires_on, outcome, notes, deleted_at FROM employee_certifications WHERE id = ?`, legacy) }, {
      id: legacy, site_id: site, employee_id: employee, category: 'medical', name: 'Legacy fitness check',
      issuer: null, issued_on: null, expires_on: null, outcome: null, notes: null, deleted_at: null,
    });
    // New writes cannot set the category to medical, insert or update.
    await t.assert.rejects(() => db.run(`INSERT INTO employee_certifications
        (id, site_id, employee_id, category, name, created_at, updated_at)
        VALUES (?, ?, ?, 'medical', 'New medical', ?, ?)`, randomUUID(), site, employee, at, at), /cannot be medical/);
    await t.assert.rejects(() => db.run('UPDATE employee_certifications SET category = ? WHERE id = ?', 'medical', legacy),
      /cannot be medical/);
    // Allowed categories still insert, and unrelated updates keep working:
    // renaming, the soft delete and moving a legacy row to an allowed category.
    const allowed = randomUUID();
    await db.run(`INSERT INTO employee_certifications
        (id, site_id, employee_id, category, name, created_at, updated_at)
        VALUES (?, ?, ?, 'training', 'New training', ?, ?)`, allowed, site, employee, at, at);
    await db.run('UPDATE employee_certifications SET name = ? WHERE id = ?', 'Legacy renamed', legacy);
    await db.run('UPDATE employee_certifications SET category = ? WHERE id = ?', 'training', legacy);
    t.assert.strictEqual((await db.get('SELECT category FROM employee_certifications WHERE id = ?', legacy)).category, 'training');
    await db.run('UPDATE employee_certifications SET deleted_at = ? WHERE id = ?', at, legacy);
    t.assert.ok((await db.get('SELECT deleted_at FROM employee_certifications WHERE id = ?', legacy)).deleted_at != null);
  });

  test(`${driver} 088 backfills memberships and exposes only effective assignments through the compatibility view`, async t => {
    const { db } = await open(t);
    const site = randomUUID(), user = randomUUID();
    const at = '2026-01-01T00:00:00.000Z';
    await migrate(observeMigrations(db, [], async version => {
      if (version !== '086') return;
      await db.run('INSERT INTO sites (id, code, name, created_at) VALUES (?, ?, ?, ?)', site, 'ROLES', 'Role backfill', at);
      await db.run(`INSERT INTO users (id, email, name, password_hash, password_algo, created_at)
        VALUES (?, ?, 'Role backfill', 'synthetic', 'scrypt', ?)`, user, 'roles-backfill@example.invalid', at);
      await db.run("INSERT INTO site_members (site_id, user_id, role) VALUES (?, ?, 'editor')", site, user);
    }), { driver, demoSandbox: false });
    const assignments = await db.all('SELECT * FROM site_role_assignments WHERE site_id = ? AND user_id = ?', site, user);
    t.assert.strictEqual(assignments.length, 1);
    t.assert.strictEqual(assignments[0].role, 'editor');
    const validFrom = assignments[0].valid_from;
    t.assert.strictEqual(validFrom instanceof Date ? validFrom.toISOString() : validFrom, '1970-01-01T00:00:00.000Z');
    t.assert.strictEqual(assignments[0].revoked_at, null);
    t.assert.strictEqual((await db.get('SELECT role FROM effective_site_members WHERE site_id = ? AND user_id = ?', site, user)).role, 'editor');
    await db.run('UPDATE site_role_assignments SET revoked_at = ? WHERE id = ?', at, assignments[0].id);
    t.assert.strictEqual(await db.get('SELECT role FROM effective_site_members WHERE site_id = ? AND user_id = ?', site, user), undefined);
  });

  test(`${driver} 113 backfills NULL presets to standard and preserves explicit presets and grants`, async t => {
    const { db } = await open(t);
    const at = '2026-01-01T00:00:00.000Z';
    const ids = { null: randomUUID(), minimal: randomUUID(), standard: randomUUID(), full: randomUUID() };
    const user = randomUUID();
    let grantsBefore;
    await migrate(observeMigrations(db, [], async version => {
      if (version !== '112') return;
      await db.run(`INSERT INTO users (id, email, name, password_hash, password_algo, created_at)
        VALUES (?, 'preset-migration@example.invalid', 'Preset migration', 'synthetic', 'scrypt', ?)`, user, at);
      for (const [preset, id] of Object.entries(ids)) {
        await db.run('INSERT INTO sites (id, code, name, module_preset, created_at) VALUES (?, ?, ?, ?, ?)',
          id, `PRESET-${preset.toUpperCase()}`, `Synthetic ${preset} site`, preset === 'null' ? null : preset, at);
      }
      await db.run(`INSERT INTO member_module_access (id, site_id, user_id, module, allowed, created_at, updated_at)
        VALUES (?, ?, ?, 'deviations', TRUE, ?, ?)`, randomUUID(), ids.null, user, at, at);
      await db.run(`INSERT INTO member_module_access (id, site_id, user_id, module, allowed, created_at, updated_at)
        VALUES (?, ?, ?, 'tasks', FALSE, ?, ?)`, randomUUID(), ids.null, user, at, at);
      grantsBefore = await db.all('SELECT * FROM member_module_access WHERE site_id = ? ORDER BY module', ids.null);
    }), { driver, demoSandbox: false });
    const readPreset = async id => (await db.get('SELECT module_preset FROM sites WHERE id = ?', id)).module_preset;
    t.assert.strictEqual(await readPreset(ids.null), 'standard');
    t.assert.strictEqual(await readPreset(ids.minimal), 'minimal');
    t.assert.strictEqual(await readPreset(ids.standard), 'standard');
    t.assert.strictEqual(await readPreset(ids.full), 'full');
    t.assert.deepStrictEqual(await db.all('SELECT * FROM member_module_access WHERE site_id = ? ORDER BY module', ids.null),
      grantsBefore);
  });

  test(`${driver} 089 records shadow decisions in a dedicated table and leaves audit history empty`, async t => {
    const { db } = await open(t);
    const site = randomUUID(), user = randomUUID();
    const at = '2026-01-01T00:00:00.000Z';
    await migrate(observeMigrations(db, [], async version => {
      if (version !== '088') return;
      await db.run('INSERT INTO sites (id, code, name, created_at) VALUES (?, ?, ?, ?)', site, 'SHADOW', 'Shadow events', at);
      await db.run(`INSERT INTO users (id, email, name, password_hash, password_algo, created_at)
        VALUES (?, ?, 'Shadow user', 'synthetic', 'scrypt', ?)`, user, 'shadow@example.invalid', at);
    }), { driver, demoSandbox: false });
    t.assert.deepStrictEqual(await db.all('SELECT * FROM audit_events'), []);
    t.assert.deepStrictEqual(await db.all('SELECT * FROM authorization_shadow_events'), []);
    const columns = driver === 'pg'
      ? (await db.all(`SELECT column_name AS name FROM information_schema.columns
          WHERE table_schema = current_schema() AND table_name = 'authorization_shadow_events'
          ORDER BY ordinal_position`)).map(row => row.name)
      : (await db.all('SELECT name FROM pragma_table_info(?) ORDER BY cid', 'authorization_shadow_events')).map(row => row.name);
    t.assert.deepStrictEqual(columns, ['id', 'site_id', 'module', 'action', 'legacy_allowed', 'shadow_allowed',
      'legacy_roles_count', 'shadow_roles_count', 'reason_code', 'observed_at']);
  });

  test(`${driver} 054 adopts the legacy demo seed table and direct replay preserves its rows`, async t => {
    const { db } = await open(t);
    const committed = [];
    let before;
    await migrate(observeMigrations(db, committed, async version => {
      if (version !== '053') return;
      await db.exec(`CREATE TABLE demo_seed_records (
        table_name TEXT NOT NULL, record_id TEXT NOT NULL, PRIMARY KEY (table_name, record_id)
      )`);
      await db.exec("INSERT INTO demo_seed_records VALUES ('sites', 'example-id'), ('tasks', 'example-id')");
      before = await db.all('SELECT * FROM demo_seed_records ORDER BY table_name, record_id');
    }), { driver, demoSandbox: false });
    assertSequence(committed, versions);
    t.assert.strictEqual(before.length, 2);
    const records = () => db.all('SELECT * FROM demo_seed_records ORDER BY table_name, record_id');
    t.assert.deepStrictEqual(await records(), before);
    await db.transaction(tx => applyMigration(tx, '054_demo_seed_records.sql', { driver }));
    t.assert.deepStrictEqual(await records(), before);
  });

  test(`${driver} 054 rejects incompatible demo seed tables and leaves the version unapplied`, async t => {
    const { db } = await open(t);
    const options = { driver, demoSandbox: false };
    const incompatible = /Migration 054: incompatible demo_seed_records schema/;
    await t.assert.rejects(migrate(observeMigrations(db, [], async version => {
      if (version !== '053') return;
      await db.exec('CREATE TABLE demo_seed_records (table_name TEXT NOT NULL)');
      await db.exec("INSERT INTO demo_seed_records VALUES ('sites')");
    }), options), incompatible);
    t.assert.strictEqual((await db.get('SELECT table_name FROM demo_seed_records')).table_name, 'sites');

    for (const definition of [
      'table_name TEXT NOT NULL, record_id INTEGER NOT NULL, PRIMARY KEY (table_name, record_id)',
      'table_name TEXT NOT NULL, record_id TEXT NOT NULL, PRIMARY KEY (record_id, table_name)',
    ]) {
      await db.exec('DROP TABLE demo_seed_records');
      await db.exec(`CREATE TABLE demo_seed_records (${definition})`);
      await t.assert.rejects(migrate(db, options), incompatible);
      t.assert.deepStrictEqual((await registry(db)).map(row => row.version), versions.filter(version => Number(version) < 54));
    }
  });
}

for (const [driver, open] of [['sqlite', temporarySqlite], ['pg', temporaryPGlite]]) {
  test(`${driver} 122 upgrades populated WIR registers without losing rows`, async t => {
    const { db } = await open(t);
    const site = randomUUID(), user = randomUUID(), place = randomUUID(), wir = randomUUID();
    const at = '2026-01-01T00:00:00.000Z';
    const committed = [];
    await migrate(observeMigrations(db, committed, async version => {
      if (version !== '121') return;
      await db.run('INSERT INTO sites (id, code, name, created_at) VALUES (?, ?, ?, ?)',
        site, 'WIR-122', 'Populated WIR site', at);
      await db.run(`INSERT INTO users (id, email, name, password_hash, password_algo, created_at)
        VALUES (?, ?, 'Synthetic WIR author', 'synthetic', 'scrypt', ?)`,
      user, 'wir-122@example.invalid', at);
      await db.run(`INSERT INTO places (id, site_id, kind, name, created_at, updated_at, created_by)
        VALUES (?, ?, 'zone', 'Synthetic zone', ?, ?, ?)`, place, site, at, at, user);
      await db.run(`INSERT INTO quality_wirs
        (id, site_id, number, display_number, title, description, place_id,
         requested_by_id, requested_at, status, version, created_at, updated_at)
        VALUES (?, ?, 1, 'WIR-0001', 'Existing WIR', 'Synthetic existing row', ?, ?, ?, 'requested', 1, ?, ?)`,
      wir, site, place, user, at, at, at);
    }), { driver, demoSandbox: false });
    t.assert.ok(committed.includes('122'));
    const row = await db.get('SELECT id, title, itp_point_id FROM quality_wirs WHERE id = ?', wir);
    t.assert.strictEqual(row.id, wir);
    t.assert.strictEqual(row.title, 'Existing WIR');
    t.assert.strictEqual(row.itp_point_id, null);
    await t.assert.rejects(() => db.run('UPDATE quality_wirs SET itp_point_id = ? WHERE id = ?',
      randomUUID(), wir), /foreign key|constraint/i);
  });
}

for (const [driver, open] of [['sqlite', temporarySqlite], ['pg', temporaryPGlite]]) {
  test(`${driver} 124 keeps append-only writes blocked while head deletion cascades history`, async t => {
    const { db } = await open(t);
    const site = randomUUID(), user = randomUUID(), place = randomUUID(), item = randomUUID();
    const task = randomUUID(), company = randomUUID();
    const at = '2030-01-01T09:00:00.000Z';
    const point = randomUUID(), itpEvent = randomUUID();
    const punch = randomUUID(), punchEvent = randomUUID();
    const commitment = randomUUID(), snapshot = randomUUID(), snapshotItem = randomUUID();
    const commitmentEvent = randomUUID(), snapshotEvent = randomUUID();
    const committed = [];
    await migrate(observeMigrations(db, committed, async version => {
      if (version !== '123') return;
      await db.run('INSERT INTO sites (id, code, name, created_at) VALUES (?, ?, ?, ?)',
        site, 'RESET-124', 'Synthetic reset site', at);
      await db.run(`INSERT INTO users (id, email, name, password_hash, password_algo, created_at)
        VALUES (?, ?, 'Synthetic reset author', 'synthetic', 'scrypt', ?)`,
      user, 'reset-124@example.invalid', at);
      await db.run(`INSERT INTO places (id, site_id, kind, name, created_at, updated_at, created_by)
        VALUES (?, ?, 'zone', 'Synthetic reset zone', ?, ?, ?)`, place, site, at, at, user);
      await db.run(`INSERT INTO site_progress_items (id, site_id, description, source_row, created_at)
        VALUES (?, ?, 'Synthetic reset activity', 1, ?)`, item, site, at);
      await db.run(`INSERT INTO tasks (id, site_id, title, executor, verifier, status, created_at)
        VALUES (?, ?, 'Synthetic reset task', 'Synthetic crew', 'Synthetic reviewer', 'todo', ?)`,
      task, site, at);
      await db.run(`INSERT INTO registry_companies (id, site_id, name, search_name, created_at, created_by)
        VALUES (?, ?, 'Synthetic reset company', 'synthetic reset company', ?, ?)`, company, site, at, user);

      await db.run(`INSERT INTO itp_points
        (id, site_id, code, type, title, acceptance_criteria, place_id, site_progress_item_id,
         status, version, created_by, created_at, updated_at)
        VALUES (?, ?, 'ITP-124', 'hold', 'Synthetic hold', 'Synthetic criterion', ?, ?,
         'ready', 2, ?, ?, ?)`, point, site, place, item, user, at, at);
      await db.run(`INSERT INTO itp_point_events
        (id, point_id, site_id, event, actor_id, at, note, version)
        VALUES (?, ?, ?, 'created', ?, ?, NULL, 1)`, itpEvent, point, site, user, at);

      await db.run(`INSERT INTO punch_items
        (id, site_id, place_id, title, description, severity, responsible_company_id,
         requested_at, status, version, created_by, created_at, updated_at)
        VALUES (?, ?, ?, 'Synthetic punch', 'Synthetic leftover', 'blocking', ?, ?, 'open', 1, ?, ?, ?)`,
      punch, site, place, company, at, user, at, at);
      await db.run(`INSERT INTO punch_item_events
        (id, item_id, site_id, event, actor_id, at, note, version)
        VALUES (?, ?, ?, 'created', ?, ?, NULL, 1)`, punchEvent, punch, site, user, at);

      await db.run(`INSERT INTO weekly_commitments
        (id, site_id, task_id, proposed_by_id, recorded_by_id, result, criterion, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, 'Synthetic result', 'Synthetic criterion', ?, ?)`,
      commitment, site, task, user, user, at, at);
      await db.run(`INSERT INTO weekly_commitment_snapshots
        (id, site_id, week_start, version, published_by_id, published_at, item_count)
        VALUES (?, ?, '2030-01-07', 1, ?, ?, 1)`, snapshot, site, user, at);
      await db.run(`INSERT INTO weekly_commitment_snapshot_items
        (id, snapshot_id, site_id, commitment_id, task_id, taken_by_id, result, criterion,
         promised_day, taken_at)
        VALUES (?, ?, ?, ?, ?, ?, 'Synthetic result', 'Synthetic criterion', '2030-01-07', ?)`,
      snapshotItem, snapshot, site, commitment, task, user, at);
      await db.run(`INSERT INTO weekly_commitment_events
        (id, site_id, commitment_id, action, actor_id, recorded_by_id, at)
        VALUES (?, ?, ?, 'proposed', ?, ?, ?)`, commitmentEvent, site, commitment, user, user, at);
      await db.run(`INSERT INTO weekly_commitment_events
        (id, site_id, snapshot_id, action, actor_id, recorded_by_id, at)
        VALUES (?, ?, ?, 'published', ?, ?, ?)`, snapshotEvent, site, snapshot, user, user, at);
    }), { driver, demoSandbox: false });
    t.assert.ok(committed.includes('124'));

    await t.assert.rejects(() => db.run('UPDATE itp_point_events SET note = ? WHERE id = ?', 'rewrite', itpEvent),
      /append-only/i);
    await t.assert.rejects(() => db.run('DELETE FROM itp_point_events WHERE id = ?', itpEvent), /append-only/i);
    await t.assert.rejects(() => db.run('UPDATE punch_item_events SET note = ? WHERE id = ?', 'rewrite', punchEvent),
      /append-only/i);
    await t.assert.rejects(() => db.run('DELETE FROM punch_item_events WHERE id = ?', punchEvent), /append-only/i);
    await t.assert.rejects(() => db.run('UPDATE weekly_commitment_snapshots SET item_count = item_count + 1 WHERE id = ?',
      snapshot), /append-only/i);
    await t.assert.rejects(() => db.run('UPDATE weekly_commitment_snapshot_items SET result = ? WHERE id = ?',
      'rewrite', snapshotItem), /append-only/i);
    await t.assert.rejects(() => db.run('DELETE FROM weekly_commitment_snapshot_items WHERE id = ?', snapshotItem),
      /append-only/i);
    await t.assert.rejects(() => db.run('UPDATE weekly_commitment_events SET source = ? WHERE id = ?',
      'rewrite', commitmentEvent), /append-only/i);
    await t.assert.rejects(() => db.run('DELETE FROM weekly_commitment_events WHERE id = ?', commitmentEvent),
      /append-only/i);
    await t.assert.rejects(() => db.run('DELETE FROM weekly_commitment_events WHERE id = ?', snapshotEvent),
      /append-only/i);

    await db.run('DELETE FROM itp_points WHERE id = ?', point);
    await db.run('DELETE FROM punch_items WHERE id = ?', punch);
    await db.run('DELETE FROM weekly_commitment_snapshots WHERE id = ?', snapshot);
    t.assert.strictEqual(await db.get('SELECT id FROM itp_point_events WHERE id = ?', itpEvent), undefined);
    t.assert.strictEqual(await db.get('SELECT id FROM punch_item_events WHERE id = ?', punchEvent), undefined);
    t.assert.strictEqual(await db.get('SELECT id FROM weekly_commitment_snapshot_items WHERE id = ?', snapshotItem), undefined);
    t.assert.strictEqual(await db.get('SELECT id FROM weekly_commitment_events WHERE id = ?', snapshotEvent), undefined);
    t.assert.ok(await db.get('SELECT id FROM weekly_commitment_events WHERE id = ?', commitmentEvent));
    await db.run('DELETE FROM weekly_commitments WHERE id = ?', commitment);
    t.assert.strictEqual(await db.get('SELECT id FROM weekly_commitment_events WHERE id = ?', commitmentEvent), undefined);
  });
}

test('demo seed CLI requires the migrated marker table for apply and reset', async t => {
  const { db, path } = await temporarySqlite(t);
  for (const flag of ['--apply', '--reset']) {
    const result = spawnSync(process.execPath, ['server/seed-demo.mjs', flag], {
      encoding: 'utf8', env: { ...process.env, DB_DRIVER: 'sqlite', DATA_DIR: path, APP_ENV: 'demo' },
    });
    t.assert.ifError(result.error);
    t.assert.strictEqual(result.status, 1);
    t.assert.match(result.stderr, /Missing demo_seed_environment table. Apply database migration 055/);
    t.assert.deepStrictEqual(await db.all("SELECT name FROM sqlite_schema WHERE type = 'table'"), []);
  }
});

test('openDb migrates an isolated PostgreSQL test schema', { skip: !isPg }, async t => {
  const database = await openTestDb();
  t.after(database.close);
  await assertMigrations(t, database.db, 'pg');
});

const hasPg16Snapshot = await readFile(new URL('pg16.schema.json', fixtureRoot))
  .then(() => true, error => {
    if (error.code !== 'ENOENT') throw error;
    return false;
  });

test('PostgreSQL 16 committed chain and openDb catalog parity', {
  skip: !isPg && 'requires an isolated real PostgreSQL 16 test database',
}, async t => {
  const blank = await openTestDb(':memory:', { migrate: false });
  t.after(blank.close);
  const expected = await migrateAndCheckCatalog(blank.db, 'pg', 'pg16', { exact: false });
  assertCatalog(logicalCatalog(expected), logicalCatalog(await readSnapshot('sqlite')), 'SQLite/PostgreSQL logical schema');
  const ordinary = await openTestDb();
  t.after(ordinary.close);
  assertCatalog(await catalog(ordinary.db, 'pg'), expected, 'PostgreSQL openDb catalog');
  await t.test('exact PostgreSQL 16 baseline', {
    skip: !hasPg16Snapshot && 'requires an initial baseline captured on real PostgreSQL 16',
  }, async () => {
    await assertPg16(blank.db);
    assertCatalog(expected, await readSnapshot('pg16'), 'pg16 final catalog');
  });
});

test('migration manifest matches both source directories and checksums', async () => {
  await verifyManifest();
});

test('manifest checks reject missing, unexpected and modified SQL in a disposable copy', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'siteassistant-manifest-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const temporary = pathToFileURL(directory + '/');
  const root = new URL('sources/', temporary);
  await cp(migrationRoot, root, { recursive: true });
  const base = await buildManifest(root);

  const latest = base.at(-1).file;
  await rm(new URL(`pg/${latest}`, root));
  await t.assert.rejects(verifyManifest(root), new RegExp(`missing pg/${latest}`));
  await rm(new URL(`sqlite/${latest}`, root));
  await t.assert.rejects(verifyManifest(root), new RegExp(`missing sqlite/${latest}.*missing pg/${latest}`, 's'));
  await cp(migrationRoot, root, { recursive: true });

  const changed = base[0].file;
  const historical = new URL(`sqlite/${changed}`, root);
  await appendFile(historical, '\n-- synthetic modification\n');
  await t.assert.rejects(verifyManifest(root), /SHA-256 changed: sqlite\/001_init.sql/);
  const rewritten = await buildManifest(root);
  t.assert.throws(() => assertManifestPrefix(base, rewritten), /Historical migration changed.*001_init.sql/);
  await cp(new URL(`sqlite/${changed}`, migrationRoot), historical);

  const next = String(Number(base.at(-1).version) + 1).padStart(3, '0');
  for (const dialect of ['sqlite', 'pg']) await writeFile(new URL(`${dialect}/${next}_synthetic.sql`, root), '-- synthetic tail\n');
  await t.assert.rejects(verifyManifest(root), /unexpected sqlite\/.*_synthetic.sql/);
  const candidate = await buildManifest(root);
  assertManifestPrefix(base, candidate);

  // Use a copy of the production runner with its two local imports and the
  // extended migration directory. The synthetic SQL is a catalog no-op.
  const server = new URL('server/', temporary);
  await mkdir(server);
  await cp(root, new URL('migrations/', server), { recursive: true });
  for (const file of ['demo-sandbox.mjs', 'operational-day.mjs']) {
    await cp(new URL(`../server/${file}`, import.meta.url), new URL(file, server));
  }
  const { migrate: migrateCandidate } = await import(new URL('migrations/index.mjs', server));
  const { db } = await temporarySqlite(t);
  const committed = [];
  const observed = observeMigrations(db, committed);
  t.assert.strictEqual(await migrateCandidate(observed, { driver: 'sqlite', demoSandbox: false }), candidate.length);
  assertSequence(committed, candidate.map(entry => entry.version));
  t.assert.deepStrictEqual((await registry(db)).map(row => row.version), committed);
  committed.length = 0;
  t.assert.strictEqual(await migrateCandidate(observed, { driver: 'sqlite', demoSandbox: false }), 0);
  assertSequence(committed, []);
  assertCatalog(await catalog(db, 'sqlite'), await readSnapshot('sqlite'), 'data-only migration catalog');
});

test('a skipped migration is detected even when the original SQL and manifest are intact', async t => {
  const { db } = await temporarySqlite(t);
  // Let the runner reach its final transaction, then roll it back and report
  // a no-op, as if the runner skipped the migration.
  const last = versions.at(-1);
  const skipped = new Error('synthetic skip');
  const adapter = {
    exec: sql => db.exec(sql),
    all: (...args) => db.all(...args),
    async transaction(fn) {
      try {
        return await db.transaction(tx => fn({
          ...tx,
          async run(sql, ...args) {
            if (/^INSERT INTO schema_migrations/i.test(sql) && args[0] === last) throw skipped;
            return await tx.run(sql, ...args);
          },
        }));
      } catch (error) {
        if (error !== skipped) throw error;
      }
    },
  };
  await t.assert.rejects(assertUpgrade(adapter, { driver: 'sqlite' }),
    new RegExp(`expected ${last}, observed end of sequence`));
});

test('commit order verification rejects swapped versions with a complete sorted registry', async t => {
  const { db } = await temporarySqlite(t);
  const observed = [];
  const correct = versions.slice(-2);
  await db.exec('CREATE TABLE schema_migrations (version TEXT PRIMARY KEY, applied_at TEXT NOT NULL)');
  const adapter = observeMigrations(db, observed);
  for (const version of correct.toReversed()) {
    await adapter.transaction(tx => tx.run('INSERT INTO schema_migrations VALUES (?, ?)', version, '2026-01-01T00:00:00Z'));
  }
  t.assert.deepStrictEqual((await registry(db)).map(row => row.version), correct);
  t.assert.throws(() => assertSequence(observed, correct),
    new RegExp(`Migration commit #1: expected ${correct[0]}, observed ${correct[1]}`));
});

test('catalog drift fails even though the migration registry is unchanged', async t => {
  const { db } = await temporarySqlite(t);
  const before = await assertUpgrade(db, { driver: 'sqlite' });
  const baseline = await readSnapshot('sqlite');
  await db.exec('DROP INDEX assistant_usage_site_pending');
  t.assert.deepStrictEqual(await registry(db), before);
  const drift = await catalog(db, 'sqlite');
  t.assert.throws(() => assertCatalog(drift, baseline, 'SQLite catalog'),
    /- index assistant_usage_site_pending \(missing\)/);
  t.assert.throws(() => assertSnapshotWithoutTail(JSON.stringify(drift), JSON.stringify(baseline), 'sqlite.schema.json'),
    /sqlite.schema.json changed without appending a migration/);
});

test('recording a migration without running its DDL is detected by the catalog', async t => {
  const { db } = await temporarySqlite(t);
  const adapter = {
    exec: sql => db.exec(sql),
    all: (...args) => db.all(...args),
    transaction: fn => db.transaction(tx => fn({
      ...tx,
      exec: sql => /^CREATE TABLE assistant_usage \(/i.test(sql) ? undefined : tx.exec(sql),
    })),
  };
  const after = await assertUpgrade(adapter, { driver: 'sqlite' });
  t.assert.deepStrictEqual(after.map(row => row.version), versions);
  const actual = await catalog(db, 'sqlite');
  const baseline = await readSnapshot('sqlite');
  t.assert.throws(() => assertCatalog(actual, baseline, 'SQLite catalog'), /- table assistant_usage \(missing\)/);
});
