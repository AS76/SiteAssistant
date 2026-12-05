import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { countAuditEvents, listAuditEvents } from '../server/audit.mjs';
import { listWorkforceLedger } from '../server/hr.mjs';
import { migrate } from '../server/migrations/index.mjs';
import { saveModuleAccess } from '../server/module-access.mjs';
import { createSite } from '../server/repository.mjs';
import { writeRegistry } from '../server/site-registry.mjs';
import { translatePlaceholders } from '../server/storage/pg.mjs';
import { SqliteStorage } from '../server/storage/sqlite.mjs';
import { workforcePersonReconciliation as batches } from '../server/workforce-reconciliation.mjs';
import { latestSourceVersion, recordWorkforceSourceVersions, sourceRevision } from '../server/workforce-source.mjs';
import { authFixture } from './helpers/auth.mjs';

const occurrence = recordId => ({ recordId, field: 'person' });
const decisionItem = ({ recordId, field, revision }, decision) => ({ recordId, field, revision, decision });
const request = (...decisions) => ({ batchId: randomUUID(), decisions });
const createDecision = name => ({ action: 'create', name, reason: 'Synthetic workforce attribution evidence' });
const link = target => ({ action: 'link', id: target.id, revision: target.revision });
const factDate = row => typeof row === 'string' ? row : row.toISOString().slice(0, 10);

for (const driver of ['sqlite', 'pg']) test(`Workforce person bridge (${driver})`, async t => {
  let db;
  if (driver === 'sqlite') {
    db = new SqliteStorage(':memory:');
    t.after(() => db.close());
    await db.exec('PRAGMA foreign_keys = ON');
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
  const auth = await authFixture(db);

  const fixture = async ({ firstName = 'Example', lastName = 'Operator', grantEditor = true,
    company = 'Synthetic company', team = 'Synthetic crew' } = {}) => {
    const site = await createSite(db, { code: randomUUID(), name: 'Synthetic workforce bridge site' });
    for (const role of ['owner', 'editor', 'verifier', 'viewer']) {
      await db.run('INSERT INTO site_members (site_id, user_id, role) VALUES (?, ?, ?)', site.id, auth.users[role].id, role);
    }
    if (grantEditor) {
      await saveModuleAccess(db, { siteId: site.id, memberId: auth.users.editor.id,
        module: 'workforce_names', allowed: true }, auth.users.owner);
    }
    const employeeId = randomUUID();
    await db.run(`INSERT INTO employees
      (id, site_id, employee_no, first_name, last_name, company, team, supervisor, hire_date, expire_date, created_at)
      VALUES (?, ?, 'SYN-WF-001', ?, ?, ?, ?, 'Synthetic supervisor',
        '2025-01-15', '2026-12-31', ?)`, employeeId, site.id, firstName, lastName, company, team, '2026-01-15T08:00:00.000Z');
    return {
      site, employeeId,
      person: name => writeRegistry(db, { siteId: site.id, collection: 'people', action: 'create' },
        { name, reason: 'Synthetic registry entry' }, auth.users.owner),
      company: name => writeRegistry(db, { siteId: site.id, collection: 'companies', action: 'create' },
        { name, reason: 'Synthetic registry entry' }, auth.users.owner),
      team: name => writeRegistry(db, { siteId: site.id, collection: 'teams', action: 'create' },
        { name, reason: 'Synthetic registry entry' }, auth.users.owner),
    };
  };

  const preview = (f, user = auth.users.editor) => batches.preview(db, f.site.id, {
    occurrences: [occurrence(f.employeeId)],
  }, user);
  const linkRow = f => db.get(`SELECT *, CAST(fact_date AS TEXT) AS fact_date_text
    FROM workforce_person_links WHERE site_id = ? AND employee_id = ?`, f.site.id, f.employeeId);
  const applyLink = async (f, person) => {
    await batches.activate(db, f.site.id, auth.users.owner);
    const [item] = (await preview(f)).items;
    const input = request(decisionItem(item, link(person)));
    await batches.decide(db, f.site.id, input, auth.users.editor);
    return { input, item, applied: await batches.apply(db, f.site.id, input.batchId, auth.users.editor) };
  };

  await t.test('Preview offers exact and prefix candidates without linking a matching name automatically', async () => {
    const f = await fixture();
    const exact = await f.person('Example Operator');
    const prefix = await f.person('Example Operator Reserve');
    const result = await preview(f);
    assert.equal(result.items.length, 1);
    assert.equal(result.items[0].status, 'unresolved');
    assert.equal(result.items[0].source.link, null);
    assert.equal(result.items[0].source.employee_no, 'SYN-WF-001');
    assert.equal(result.items[0].candidates.total, 2);
    assert.deepEqual(result.items[0].candidates.records.map(row => row.id), [exact.id, prefix.id]);
    assert.equal(await linkRow(f), undefined);
  });

  await t.test('Link stores registry identity and source provenance with one workforce audit event', async () => {
    const f = await fixture();
    const person = await f.person('Example Operator');
    const auditBefore = await db.all('SELECT id FROM audit_events WHERE site_id = ?', f.site.id);
    const { input, applied } = await applyLink(f, person);
    assert.equal(applied.counts.applied, 1);
    const [currentItem] = (await preview(f)).items;
    assert.equal(currentItem.status, 'matched');
    assert.deepEqual(currentItem.source.link, { id: person.id, label: 'Example Operator' });
    const stored = await linkRow(f);
    assert.equal(stored.person_id, person.id);
    assert.equal(stored.person_label, 'Example Operator');
    assert.equal(stored.person_batch_id, input.batchId);
    assert.equal(stored.source_employee_no, 'SYN-WF-001');
    assert.equal(stored.source_namespace, 'planning-workbook');
    assert.match(factDate(stored.fact_date_text), /^\d{4}-\d{2}-\d{2}$/);
    assert.ok(stored.person_attributed_at);
    const priorAudits = new Set(auditBefore.map(row => row.id));
    const appended = (await db.all(`SELECT id, entity_type, entity_id, action, changes FROM audit_events
      WHERE site_id = ?`, f.site.id)).filter(row => !priorAudits.has(row.id));
    assert.equal(appended.length, 1);
    assert.equal(appended[0].entity_type, 'workforce_person_link');
    assert.equal(appended[0].entity_id, f.employeeId);
    assert.equal(appended[0].action, 'update');
    assert.deepEqual(JSON.parse(appended[0].changes).note,
      { action: 'attribution_applied', batchId: input.batchId, slot: 'person' });
  });

  await t.test('Workforce audit events require manager roles and both attribution modules', async () => {
    const f = await fixture();
    const person = await f.person('Example Operator');
    const verifierCountBefore = await countAuditEvents(db, { siteId: f.site.id }, auth.users.verifier);
    await applyLink(f, person);

    await assert.rejects(() => listAuditEvents(db, {
      siteId: f.site.id, entityType: 'workforce_person_link',
    }, auth.users.verifier), { status: 403 });
    const verifierEvents = await listAuditEvents(db, { siteId: f.site.id }, auth.users.verifier);
    assert.ok(verifierEvents.every(event => event.entity_type !== 'workforce_person_link'));
    assert.equal(await countAuditEvents(db, { siteId: f.site.id }, auth.users.verifier), verifierCountBefore);

    const ownerFiltered = await listAuditEvents(db, {
      siteId: f.site.id, entityType: 'workforce_person_link',
    }, auth.users.owner);
    assert.equal(ownerFiltered.length, 1);
    assert.equal(ownerFiltered[0].entity_id, f.employeeId);
    const ownerEvents = await listAuditEvents(db, { siteId: f.site.id }, auth.users.owner);
    assert.ok(ownerEvents.some(event => event.entity_type === 'workforce_person_link'));
    assert.equal(await countAuditEvents(db, {
      siteId: f.site.id, entityType: 'workforce_person_link',
    }, auth.users.owner), 1);
  });

  await t.test('Create creates a registry person and links the employee to it', async () => {
    const f = await fixture();
    await batches.activate(db, f.site.id, auth.users.owner);
    const [item] = (await preview(f)).items;
    const input = request(decisionItem(item, createDecision('Example Operator')));
    await batches.decide(db, f.site.id, input, auth.users.editor);
    const applied = await batches.apply(db, f.site.id, input.batchId, auth.users.editor);
    assert.equal(applied.counts.applied, 1);
    const person = await db.get('SELECT id, name FROM registry_people WHERE site_id = ?', f.site.id);
    assert.equal(person.name, 'Example Operator');
    assert.equal((await linkRow(f)).person_id, applied.items[0].target.id);
    assert.equal(applied.items[0].target.id, person.id);
  });

  await t.test('Decide is idempotent for the same decision and rejects a conflicting retry', async () => {
    const f = await fixture();
    await batches.activate(db, f.site.id, auth.users.owner);
    const [item] = (await preview(f)).items;
    const input = request(decisionItem(item, createDecision('Example Operator')));
    const decided = await batches.decide(db, f.site.id, input, auth.users.editor);
    assert.deepEqual(await batches.decide(db, f.site.id, input, auth.users.editor), decided);
    const conflicting = { ...input, decisions: [decisionItem(item,
      { ...createDecision('Example Operator'), reason: 'Different synthetic evidence' })] };
    await assert.rejects(() => batches.decide(db, f.site.id, conflicting, auth.users.editor),
      { status: 409, code: 'RECONCILIATION_DECISION_CONFLICT' });
  });

  await t.test('A registry revision change after preview refuses the stale decision', async () => {
    const f = await fixture();
    const person = await f.person('Example Operator');
    await batches.activate(db, f.site.id, auth.users.owner);
    const [item] = (await preview(f)).items;
    await db.run('UPDATE registry_people SET revision = revision + 1 WHERE site_id = ? AND id = ?', f.site.id, person.id);
    const input = request(decisionItem(item, link(person)));
    await assert.rejects(() => batches.decide(db, f.site.id, input, auth.users.editor),
      { status: 409, code: 'RECONCILIATION_STALE' });
    assert.equal(await linkRow(f), undefined);
  });

  await t.test('A source identity change refuses the decided batch and allows a fresh decision', async () => {
    const f = await fixture();
    const person = await f.person('Example Operator');
    await batches.activate(db, f.site.id, auth.users.owner);
    const [item] = (await preview(f)).items;
    const input = request(decisionItem(item, link(person)));
    await batches.decide(db, f.site.id, input, auth.users.editor);
    await db.run('UPDATE employees SET source_entity_key_id = ? WHERE site_id = ? AND id = ?',
      randomUUID(), f.site.id, f.employeeId);
    const stale = await batches.apply(db, f.site.id, input.batchId, auth.users.editor);
    assert.equal(stale.counts.stale, 1);
    assert.equal(stale.counts.applied, 0);
    assert.equal(await linkRow(f), undefined);

    const [freshItem] = (await preview(f)).items;
    const freshInput = request(decisionItem(freshItem, link(person)));
    await batches.decide(db, f.site.id, freshInput, auth.users.editor);
    const applied = await batches.apply(db, f.site.id, freshInput.batchId, auth.users.editor);
    assert.equal(applied.counts.applied, 1);
    assert.equal((await linkRow(f)).person_id, person.id);
  });

  await t.test('An applied link is reopened and rebound when the source identity changes', async () => {
    const f = await fixture();
    const originalIdentity = randomUUID();
    const replacementIdentity = randomUUID();
    await db.run('UPDATE employees SET source_entity_key_id = ? WHERE site_id = ? AND id = ?',
      originalIdentity, f.site.id, f.employeeId);
    const originalPerson = await f.person('Example Operator');
    const replacementPerson = await f.person('Example Operator Reserve');
    const { applied } = await applyLink(f, originalPerson);
    assert.equal(applied.counts.applied, 1);
    assert.equal((await linkRow(f)).source_entity_key_id, originalIdentity);

    await db.run('UPDATE employees SET source_entity_key_id = ? WHERE site_id = ? AND id = ?',
      replacementIdentity, f.site.id, f.employeeId);
    const [freshItem] = (await preview(f)).items;
    assert.equal(freshItem.status, 'unresolved');
    assert.equal(freshItem.source.link, null);
    assert.equal(freshItem.source.person_id, undefined);
    assert.equal(freshItem.candidates.total, 2);
    assert.deepEqual(new Set(freshItem.candidates.records.map(row => row.id)),
      new Set([originalPerson.id, replacementPerson.id]));

    const freshInput = request(decisionItem(freshItem, link(replacementPerson)));
    await batches.decide(db, f.site.id, freshInput, auth.users.editor);
    const rebound = await batches.apply(db, f.site.id, freshInput.batchId, auth.users.editor);
    assert.equal(rebound.counts.applied, 1);
    const stored = await linkRow(f);
    assert.equal(stored.person_id, replacementPerson.id);
    assert.equal(stored.source_entity_key_id, replacementIdentity);
    const [currentItem] = (await preview(f)).items;
    assert.equal(currentItem.status, 'matched');
    assert.deepEqual(currentItem.source.link,
      { id: replacementPerson.id, label: 'Example Operator Reserve' });
  });

  await t.test('Homonyms are both offered and neither is selected automatically', async () => {
    const f = await fixture();
    const first = await f.person('Example Operator');
    const second = await f.person('Example Operator');
    const [item] = (await preview(f)).items;
    assert.equal(item.status, 'unresolved');
    assert.equal(item.source.link, null);
    assert.equal(item.candidates.total, 2);
    assert.deepEqual(new Set(item.candidates.records.map(row => row.id)), new Set([first.id, second.id]));
    assert.equal(await linkRow(f), undefined);
  });

  await t.test('Adoption and rollback require an owner with both attribution modules', async () => {
    const f = await fixture();
    await saveModuleAccess(db, { siteId: f.site.id, memberId: auth.users.editor.id,
      module: 'registry', allowed: true }, auth.users.owner);
    await assert.rejects(() => batches.activate(db, f.site.id, auth.users.editor),
      { status: 403, code: 'WORKFORCE_FORBIDDEN' });

    const person = await f.person('Example Operator');
    assert.equal((await batches.activate(db, f.site.id, auth.users.owner)).enabled, true);
    const [item] = (await preview(f)).items;
    const input = request(decisionItem(item, link(person)));
    await batches.decide(db, f.site.id, input, auth.users.editor);
    await batches.apply(db, f.site.id, input.batchId, auth.users.editor);
    await assert.rejects(() => batches.rollback(db, f.site.id, input.batchId,
      { reason: 'Synthetic forbidden workforce compensation' }, auth.users.editor),
      { status: 403, code: 'WORKFORCE_FORBIDDEN' });
    const compensated = await batches.rollback(db, f.site.id, input.batchId,
      { reason: 'Synthetic owner workforce compensation' }, auth.users.owner);
    assert.equal(compensated.items[0].status, 'compensated');
  });

  await t.test('Rollback compensates its own batch and preserves a later replacement batch', async () => {
    const own = await fixture();
    const ownPerson = await own.person('Example Operator');
    const { input: ownBatch } = await applyLink(own, ownPerson);
    const compensated = await batches.rollback(db, own.site.id, ownBatch.batchId,
      { reason: 'Synthetic workforce compensation' }, auth.users.owner);
    assert.equal(compensated.items[0].status, 'compensated');
    assert.equal(await linkRow(own), undefined);
    assert.ok(await db.get('SELECT id FROM registry_people WHERE site_id = ? AND id = ?', own.site.id, ownPerson.id));

    const f = await fixture();
    const firstPerson = await f.person('Example Operator');
    const replacement = await f.person('Replacement Example Operator');
    const { input: firstBatch } = await applyLink(f, firstPerson);
    const [replacementItem] = (await preview(f)).items;
    const secondBatch = request(decisionItem(replacementItem, link(replacement)));
    await batches.decide(db, f.site.id, secondBatch, auth.users.editor);
    await batches.apply(db, f.site.id, secondBatch.batchId, auth.users.editor);
    const superseded = await batches.rollback(db, f.site.id, firstBatch.batchId,
      { reason: 'Synthetic superseded workforce compensation' }, auth.users.owner);
    assert.deepEqual({ status: superseded.items[0].status, code: superseded.items[0].code },
      { status: 'conflicting', code: 'WORKFORCE_PERSON_SUPERSEDED' });
    const current = await linkRow(f);
    assert.equal(current.person_id, replacement.id);
    assert.equal(current.person_batch_id, secondBatch.batchId);
  });

  await t.test('Re-attribution after apply and rollback gets a fresh monotonic revision', async () => {
    const f = await fixture();
    const firstPerson = await f.person('Example Operator');
    const secondPerson = await f.person('Example Operator Reserve');
    const { input: firstBatch, item: firstItem, applied: first } = await applyLink(f, firstPerson);
    assert.equal(first.counts.applied, 1);
    assert.equal(firstItem.source.attribution_revision, 0);

    const rollback = await batches.rollback(db, f.site.id, firstBatch.batchId,
      { reason: 'Synthetic workforce re-attribution compensation' }, auth.users.owner);
    assert.equal(rollback.items[0].status, 'compensated');
    assert.equal(await linkRow(f), undefined);

    // The compensation keeps the applied receipt, so the next decision for the
    // unchanged employee must not reuse the source revision that receipt marked.
    await batches.activate(db, f.site.id, auth.users.owner);
    const decideAndApply = async target => {
      const [item] = (await preview(f)).items;
      const input = request(decisionItem(item, link(target)));
      await batches.decide(db, f.site.id, input, auth.users.editor);
      const applied = await batches.apply(db, f.site.id, input.batchId, auth.users.editor);
      return { item, input, applied };
    };
    const second = await decideAndApply(secondPerson);
    assert.equal(second.applied.counts.applied, 1);
    assert.equal(second.item.source.attribution_revision, 1);
    assert.notEqual(second.item.revision, firstItem.revision);
    assert.equal((await linkRow(f)).person_id, secondPerson.id);

    // Returning to a previously observed target is a new attribution too.
    await batches.rollback(db, f.site.id, second.input.batchId,
      { reason: 'Synthetic workforce return compensation' }, auth.users.owner);
    await batches.activate(db, f.site.id, auth.users.owner);
    const third = await decideAndApply(firstPerson);
    assert.equal(third.applied.counts.applied, 1);
    assert.equal(third.item.source.attribution_revision, 2);
    assert.equal((await linkRow(f)).person_id, firstPerson.id);
    assert.equal(new Set([firstItem.revision, second.item.revision, third.item.revision]).size, 3);
    assert.equal((await db.get(`SELECT CAST(count(*) AS INTEGER) AS total FROM reconciliation_items
      WHERE site_id = ? AND module = 'workforce' AND applied_at IS NOT NULL`, f.site.id)).total, 3);
  });

  await t.test('Viewer and editor without workforce_names are refused', async () => {
    const f = await fixture();
    await assert.rejects(() => preview(f, auth.users.viewer), { status: 403, code: 'WORKFORCE_FORBIDDEN' });
    const ungranted = await fixture({ grantEditor: false });
    await assert.rejects(() => preview(ungranted), { status: 403, code: 'WORKFORCE_FORBIDDEN' });
  });

  await t.test('Deleting the replaceable employee row leaves dangling provenance and the registry person intact', async () => {
    const f = await fixture();
    const person = await f.person('Example Operator');
    await applyLink(f, person);
    await db.run('DELETE FROM employees WHERE site_id = ? AND id = ?', f.site.id, f.employeeId);
    const stored = await linkRow(f);
    assert.equal(stored.employee_id, f.employeeId);
    assert.equal(stored.source_employee_no, 'SYN-WF-001');
    assert.equal(stored.person_id, person.id);
    assert.ok(await db.get('SELECT id FROM registry_people WHERE site_id = ? AND id = ?', f.site.id, person.id));
  });

  await t.test('Hire and expiry source dates never enter the bridge API projections', async () => {
    const f = await fixture();
    const person = await f.person('Example Operator');
    const before = await preview(f);
    assert.doesNotMatch(JSON.stringify(before), /hire_date|expire_date/);
    await batches.activate(db, f.site.id, auth.users.owner);
    const input = request(decisionItem(before.items[0], link(person)));
    await batches.decide(db, f.site.id, input, auth.users.editor);
    const read = await batches.read(db, f.site.id, input.batchId, auth.users.editor);
    const applied = await batches.apply(db, f.site.id, input.batchId, auth.users.editor);
    for (const projection of [read, applied]) assert.doesNotMatch(JSON.stringify(projection), /hire_date|expire_date/);
  });

  const previewField = (f, field, user = auth.users.editor) => batches.preview(db, f.site.id, {
    occurrences: [{ recordId: f.employeeId, field }],
  }, user);
  const decideField = async (f, field, decision) => {
    await batches.activate(db, f.site.id, auth.users.owner);
    const [item] = (await previewField(f, field)).items;
    const input = request(decisionItem(item, decision));
    await batches.decide(db, f.site.id, input, auth.users.editor);
    return { input, item, applied: await batches.apply(db, f.site.id, input.batchId, auth.users.editor) };
  };
  const linkRowOf = (f, table) =>
    db.get(`SELECT * FROM ${table} WHERE site_id = ? AND employee_id = ?`, f.site.id, f.employeeId);

  await t.test('Company slot links only the explicitly chosen registry company', async () => {
    const f = await fixture();
    const company = await f.company('Synthetic company');
    const reserve = await f.company('Synthetic company reserve');
    const [before] = (await previewField(f, 'company')).items;
    assert.equal(before.status, 'unresolved');
    assert.equal(before.source.original, 'Synthetic company');
    assert.equal(before.candidates.total, 2);
    assert.deepEqual(before.candidates.records.map(row => row.id), [company.id, reserve.id]);
    assert.equal(await linkRowOf(f, 'workforce_company_links'), undefined);
    const { input, applied } = await decideField(f, 'company', link(company));
    assert.equal(applied.counts.applied, 1);
    const stored = await linkRowOf(f, 'workforce_company_links');
    assert.equal(stored.company_id, company.id);
    assert.equal(stored.company_label, 'Synthetic company');
    assert.equal(stored.company_batch_id, input.batchId);
    assert.equal(stored.source_employee_no, 'SYN-WF-001');
    const audit = await db.get(`SELECT entity_type, changes FROM audit_events
      WHERE site_id = ? AND entity_type = 'workforce_company_link'`, f.site.id);
    assert.equal(audit.entity_type, 'workforce_company_link');
    assert.deepEqual(JSON.parse(audit.changes).note,
      { action: 'attribution_applied', batchId: input.batchId, slot: 'company' });
  });

  await t.test('Crew slot links an explicitly chosen registry crew and audits it separately', async () => {
    const f = await fixture();
    const team = await f.team('Synthetic crew');
    const { applied } = await decideField(f, 'team', link(team));
    assert.equal(applied.counts.applied, 1);
    const stored = await linkRowOf(f, 'workforce_team_links');
    assert.equal(stored.team_id, team.id);
    assert.equal(stored.team_label, 'Synthetic crew');
    assert.ok(await db.get(`SELECT id FROM audit_events WHERE site_id = ? AND entity_type = 'workforce_team_link'`, f.site.id));
  });

  await t.test('A parentless company or crew value stays unresolved and explicit creation is required', async () => {
    const f = await fixture({ company: null, team: null });
    for (const field of ['company', 'team']) {
      const [item] = (await previewField(f, field)).items;
      assert.equal(item.status, 'unresolved');
      assert.equal(item.source.original, null);
      assert.equal(item.candidates.total, 0);
      const { applied } = await decideField(f, field, createDecision(`Synthetic parentless ${field}`));
      assert.equal(applied.counts.applied, 1);
    }
    assert.equal((await db.get('SELECT name FROM registry_companies WHERE site_id = ?', f.site.id)).name,
      'Synthetic parentless company');
    assert.equal((await db.get('SELECT name FROM registry_teams WHERE site_id = ?', f.site.id)).name,
      'Synthetic parentless team');
  });

  await t.test('The versioned ledger is idempotent, records drift and closes disappeared rows', async () => {
    const f = await fixture();
    const row = { id: f.employeeId, employee_no: 'SYN-WF-001', first_name: 'Example', last_name: 'Operator',
      company: 'Synthetic company', team: 'Synthetic crew', source_entity_key_id: null };
    const at = '2026-01-15T08:00:00.000Z';
    await recordWorkforceSourceVersions(db, { siteId: f.site.id, rows: [row], kind: 'workbook', ref: 'run-1', at });
    assert.equal((await db.all('SELECT * FROM workforce_source_versions WHERE site_id = ?', f.site.id)).length, 1);
    await recordWorkforceSourceVersions(db, { siteId: f.site.id, rows: [row], kind: 'workbook', ref: 'run-2', at });
    assert.equal((await db.all('SELECT * FROM workforce_source_versions WHERE site_id = ?', f.site.id)).length, 1);
    const changed = { ...row, company: 'Synthetic revised company' };
    await recordWorkforceSourceVersions(db, { siteId: f.site.id, rows: [changed], kind: 'workbook', ref: 'run-3',
      at: '2026-01-16T08:00:00.000Z' });
    const versions = await db.all(`SELECT * FROM workforce_source_versions WHERE site_id = ?
      ORDER BY observed_at, id`, f.site.id);
    assert.equal(versions.length, 2);
    assert.equal(versions.filter(version => version.closed_at === null).length, 1);
    assert.equal(versions.filter(version => version.close_reason === 'superseded').length, 1);
    assert.equal(versions[0].source_revision, sourceRevision(row));
    await recordWorkforceSourceVersions(db, { siteId: f.site.id, rows: [], kind: 'promotion', complete: true,
      at: '2026-01-17T08:00:00.000Z' });
    const latest = await latestSourceVersion(db, f.site.id, f.employeeId);
    assert.equal(latest.close_reason, 'disappeared');
    assert.equal(latest.company, 'Synthetic revised company');
    assert.doesNotMatch(JSON.stringify(latest), /hire_date|expire_date|qualification/);
  });

  await t.test('Same employee number on two sites never shares a ledger or a bridge row', async () => {
    const a = await fixture(), b = await fixture();
    const at = '2026-01-15T08:00:00.000Z';
    for (const f of [a, b]) await recordWorkforceSourceVersions(db, {
      siteId: f.site.id,
      rows: [{ id: f.employeeId, employee_no: 'SYN-WF-001', first_name: 'Example', last_name: 'Operator',
        company: 'Synthetic company', team: 'Synthetic crew', source_entity_key_id: null }],
      kind: 'workbook', at,
    });
    assert.equal((await db.all('SELECT * FROM workforce_source_versions WHERE site_id = ?', a.site.id)).length, 1);
    assert.equal((await db.all('SELECT * FROM workforce_source_versions WHERE site_id = ?', b.site.id)).length, 1);
    assert.equal(await db.get(`SELECT * FROM workforce_source_versions WHERE employee_id = ? AND site_id = ?`,
      a.employeeId, b.site.id), undefined);
    const person = await a.person('Example Operator');
    await decideField(a, 'person', link(person));
    assert.equal((await db.all('SELECT * FROM workforce_person_links WHERE site_id = ?', b.site.id)).length, 0);
  });

  await t.test('A promotion-deleted employee remains reviewable as disappeared and cannot be re-linked', async () => {
    const f = await fixture();
    const person = await f.person('Example Operator');
    const at = '2026-01-15T08:00:00.000Z';
    await recordWorkforceSourceVersions(db, { siteId: f.site.id, rows: [{ id: f.employeeId,
      employee_no: 'SYN-WF-001', first_name: 'Example', last_name: 'Operator',
      company: 'Synthetic company', team: 'Synthetic crew', source_entity_key_id: null }], kind: 'promotion', at });
    await applyLink(f, person);
    await db.run('DELETE FROM employees WHERE site_id = ? AND id = ?', f.site.id, f.employeeId);
    const [item] = (await previewField(f, 'person')).items;
    assert.equal(item.status, 'unresolved');
    assert.equal(item.source.disappeared, true);
    assert.deepEqual(item.source.previousLink, { id: person.id, label: 'Example Operator' });
    const input = request(decisionItem(item, link(person)));
    await batches.decide(db, f.site.id, input, auth.users.editor);
    const applied = await batches.apply(db, f.site.id, input.batchId, auth.users.editor);
    assert.equal(applied.counts.conflicting, 1);
    assert.equal(applied.items[0].code, 'WORKFORCE_SOURCE_DISAPPEARED');
  });

  await t.test('The review ledger lists promotion-deleted rows and never duplicates live employees', async () => {
    const f = await fixture();
    const at = '2026-01-15T08:00:00.000Z';
    await recordWorkforceSourceVersions(db, { siteId: f.site.id, rows: [{ id: f.employeeId,
      employee_no: 'SYN-WF-001', first_name: 'Example', last_name: 'Operator',
      company: 'Synthetic company', team: 'Synthetic crew', source_entity_key_id: null }], kind: 'workbook', at });
    // A live projection row is reviewed from employees, not from the ledger.
    assert.deepEqual(await listWorkforceLedger(db, { siteId: f.site.id }, auth.users.editor), []);
    const person = await f.person('Example Operator');
    await applyLink(f, person);
    // The complete promotion replaces the projection and closes absent rows.
    await recordWorkforceSourceVersions(db, { siteId: f.site.id, rows: [], kind: 'promotion', complete: true,
      at: '2026-01-17T08:00:00.000Z' });
    await db.run('DELETE FROM employees WHERE site_id = ? AND id = ?', f.site.id, f.employeeId);
    const [ledgerRow] = await listWorkforceLedger(db, { siteId: f.site.id }, auth.users.editor);
    assert.equal(ledgerRow.id, f.employeeId);
    assert.equal(ledgerRow.employee_no, 'SYN-WF-001');
    assert.equal(ledgerRow.first_name, 'Example');
    assert.equal(ledgerRow.last_name, 'Operator');
    assert.equal(ledgerRow.company, 'Synthetic company');
    assert.equal(ledgerRow.team, 'Synthetic crew');
    assert.ok(ledgerRow.closed_at);
    assert.doesNotMatch(JSON.stringify(ledgerRow), /hire_date|expire_date|qualification|contact/);
    const [item] = (await previewField(f, 'person')).items;
    assert.equal(item.source.disappeared, true);
    assert.deepEqual(item.source.previousLink, { id: person.id, label: 'Example Operator' });
    await assert.rejects(() => listWorkforceLedger(db, { siteId: f.site.id }, auth.users.verifier),
      { status: 403, code: 'MODULE_FORBIDDEN' });
    // Re-promoting the same employee row removes it from the disappeared list.
    await db.run(`INSERT INTO employees
      (id, site_id, employee_no, first_name, last_name, company, team, supervisor, hire_date, expire_date, created_at)
      VALUES (?, ?, 'SYN-WF-001', 'Example', 'Operator', 'Synthetic company', 'Synthetic crew', 'Synthetic supervisor',
        '2025-01-15', '2026-12-31', ?)`, f.employeeId, f.site.id, at);
    assert.deepEqual(await listWorkforceLedger(db, { siteId: f.site.id }, auth.users.editor), []);
  });

  await t.test('The review ledger returns only the latest disappeared observation per employee', async () => {
    const f = await fixture();
    const row = { id: f.employeeId, employee_no: 'SYN-WF-001', first_name: 'Example', last_name: 'Operator',
      company: 'Synthetic company', team: 'Synthetic crew', source_entity_key_id: null };
    await recordWorkforceSourceVersions(db, { siteId: f.site.id, rows: [row], kind: 'workbook',
      at: '2026-01-15T08:00:00.000Z' });
    await recordWorkforceSourceVersions(db, { siteId: f.site.id, rows: [], kind: 'promotion', complete: true,
      at: '2026-01-16T08:00:00.000Z' });
    await recordWorkforceSourceVersions(db, { siteId: f.site.id, rows: [row], kind: 'promotion',
      at: '2026-02-01T08:00:00.000Z' });
    await recordWorkforceSourceVersions(db, { siteId: f.site.id, rows: [], kind: 'promotion', complete: true,
      at: '2026-02-02T08:00:00.000Z' });
    await db.run('DELETE FROM employees WHERE site_id = ? AND id = ?', f.site.id, f.employeeId);
    const ledger = await listWorkforceLedger(db, { siteId: f.site.id }, auth.users.editor);
    assert.equal(ledger.length, 1);
    assert.equal(ledger[0].id, f.employeeId);
    assert.equal(new Date(ledger[0].closed_at).toISOString(), '2026-02-02T08:00:00.000Z');
  });

  await t.test('Verifier and viewer cannot review company or crew attribution', async () => {
    const f = await fixture();
    for (const field of ['company', 'team']) {
      await assert.rejects(() => previewField(f, field, auth.users.verifier),
        { status: 403, code: 'WORKFORCE_FORBIDDEN' });
      await assert.rejects(() => previewField(f, field, auth.users.viewer),
        { status: 403, code: 'WORKFORCE_FORBIDDEN' });
    }
  });
});
