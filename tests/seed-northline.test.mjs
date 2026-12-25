import { provisionDemoFixture, withDemoEnvironment } from './helpers/demo-seed.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createLoginLimiter, login } from '../server/auth.mjs';
import { certificationStatus } from '../server/certifications.mjs';
import { isWorkingDay, nextWorkingDay } from '../server/demo-fixture-dates.mjs';

// The seed window counts working days backwards from a reference day; the
// tests derive the same grid with this helper (offset must be negative or 0).
const workingDayBack = (day, offset, jurisdiction) => {
  let current = day;
  for (let step = 0; step < offset; step++) {
    do { const d = new Date(`${current}T12:00:00.000Z`); d.setUTCDate(d.getUTCDate() - 1); current = d.toISOString().slice(0, 10); }
    while (!isWorkingDay(current, jurisdiction));
  }
  return current;
};
import { operationalDate } from '../server/operational-day.mjs';
import { listProgressStatus } from '../server/progress-status.mjs';
import { declaredAttachmentLocators, declaredAttachmentObjects, materialiseAttachmentObjects } from '../server/seed-northline.mjs';
import { compositeKeys, fixtureRecordId, northlineLedgerPrefix } from '../server/demo-seed-registry.mjs';
import { apply as applyDemo, classifyUnregistered, reset as resetDemo, resetAndApply } from '../server/seed-demo.mjs';
import { apply, buildDataset, plan, registerExisting, reset } from '../server/seed-northline.mjs';
import { isPg, openSqliteTestDb, openTestDb } from './helpers/db.mjs';
import { wbsDatabase } from './helpers/wbs.mjs';

const EXPECTED = {
  sites: 2, users: 11, site_members: 18, project_structure: 48, tasks: 36, task_events: 88, diary: 88, attachments: 118,
  progress_types: 6, progress_type_steps: 10, site_progress_items: 24, site_progress_item_steps: 40, progress_entries: 72,
  progress_declarations: 6, progress_declaration_events: 10, audit_events: 10,
  employees: 28, work_days: 1120, time_bookings: 240, employee_certifications: 20,
  deviations: 16, deviation_links: 4, cost_impacts: 2, cost_impact_deviations: 2,
  tools: 16, hse_events: 20, hse_assets: 4, hse_inspections: 8, hse_inspection_items: 64,
  purchase_orders: 6, purchase_order_items: 8, packages: 8, package_items: 8,
  shipments: 4, shipment_packages: 4, shipment_receipts: 4,
  places: 46, wbs_place_links: 28,
  assets: 34, asset_positions: 40, asset_replacements: 2,
  documents: 20, document_revisions: 30, document_revision_events: 34, document_events: 2,
  correspondence: 14, correspondence_recipients: 18, correspondence_events: 36,
  correspondence_transmittal_items: 4, correspondence_snapshots: 10,
  quality_ncr_counters: 2, quality_ncrs: 12, quality_ncr_responses: 8, quality_ncr_events: 30,
  quality_wir_counters: 2, quality_wirs: 12, quality_wir_events: 24,
  registry_companies: 8, registry_teams: 6,
  registry_people: 28, registry_affiliations: 28, registry_team_memberships: 34,
  registry_account_links: 6, registry_authority_roles: 4,
  itp_points: 18, itp_point_events: 48, punch_items: 12, punch_item_events: 34,
  weekly_commitments: 10, weekly_commitment_snapshots: 2, weekly_commitment_snapshot_items: 6,
  weekly_commitment_events: 26, handover_dossiers: 2, handover_dossier_revisions: 2,
  handover_revision_refs: 8,
};

// Per-locale seeded company names (IT for NL-IT-01, UK for NL-UK-01); the
// simulation marker lives on the site location, not on company names.
const COMPANIES_BY_SITE = {
  IT: ['Montaggi Tramagel', 'Impianti Veltoluce', 'Controlli Listarovo', 'Forniture Ramofuso'],
  UK: ['Flintmere Mechanical', 'Copperquill Electrical', 'Nacrewharf Controls', 'Coilfen Supplies'],
};

async function snapshot(db) {
  const tables = [...Object.keys(EXPECTED), 'sessions', 'demo_seed_records'];
  const result = {};
  for (const table of tables) {
    result[table] = (await db.all(`SELECT * FROM ${table}`)).map(row => JSON.stringify(row)).sort();
  }
  return result;
}

test('Northline dry-run plan reports both sites and all seeded table counts', () => {
  assert.deepEqual(plan().counts, EXPECTED);
  assert.deepEqual(plan().sites.map(site => site.code), ['NL-IT-01', 'NL-UK-01']);
});

// F-11: a site account carries the name of the person registry_account_links
// points at, so the register never shows an account named after someone else.
// The assertion is on the link, not on a literal name: the workforce names of
// PEOPLE stay free to change together with their accounts.
test('every linked Northline account is named after the person it links to', () => {
  const dataset = buildDataset();
  const users = new Map(dataset.get('users').map(user => [user.id, user]));
  const people = new Map(dataset.get('registry_people').map(person => [person.id, person]));
  const links = dataset.get('registry_account_links');
  assert.equal(links.length, 6);
  for (const link of links) {
    const account = users.get(link.account_id);
    const person = people.get(link.person_id);
    assert.ok(account && person, `link ${link.id} resolves to an account and a person`);
    assert.equal(account.name, person.name, `${account.email} is named after its linked person`);
  }
});

// F-14: the three viewer accounts are not appointments. They hold one
// authorising role on both sites and no explicit module row, so a name that
// reads as a review appointment would promise an authority the seed does not
// grant. The names declare the viewer role; logins, emails, ids, roles and
// module access are unchanged (the roles are pinned by email further down).
test('the seeded viewer accounts declare the viewer role instead of a review appointment', () => {
  const dataset = buildDataset();
  const viewers = Object.fromEntries(dataset.get('users')
    .filter(user => user.email.startsWith('viewer'))
    .map(user => [user.email, user.name]));
  assert.deepEqual(viewers, {
    'viewer@northline.invalid': 'Northline Portfolio viewer',
    'viewer.schedule@northline.invalid': 'Northline Schedule viewer',
    'viewer.logistics@northline.invalid': 'Northline Logistics viewer',
  });
});

test('Northline rows are coherent and reapply/reset preserve the five existing demo sites', t => withDemoEnvironment(async () => {
  const db = await wbsDatabase(t, 'sqlite');
  await provisionDemoFixture(db);
  await applyDemo(db);
  for (const site of await db.all('SELECT code, module_preset FROM sites WHERE code LIKE ?', 'FITT-%')) {
    assert.equal(site.module_preset, 'standard', `${site.code} fixture keeps explicit standard preset`);
  }
  const baseline = await snapshot(db);
  assert.deepEqual((await db.all('SELECT code FROM sites ORDER BY code')).map(row => row.code),
    ['FITT-01', 'FITT-02', 'FITT-03', 'FITT-04', 'FITT-05']);
  const classicTasks = await db.all(`SELECT t.status, t.declared_at, t.verified_at, t.created_at, submitted.at AS submitted_at, checked.at AS checked_at
    FROM tasks t
    JOIN task_events submitted ON submitted.task_id = t.id AND submitted.action = 'submit'
    LEFT JOIN task_events checked ON checked.task_id = t.id AND checked.action = 'verify'`);
  assert.ok(classicTasks.some(task => task.status === 'to_verify'));
  assert.ok(classicTasks.some(task => task.checked_at));
  for (const task of classicTasks) {
    assert.equal(task.declared_at, task.submitted_at);
    assert.equal(task.verified_at, task.checked_at);
    assert.ok(task.declared_at >= task.created_at);
    if (task.verified_at) assert.ok(task.verified_at > task.declared_at);
  }

  const password = randomBytes(24).toString('base64url');
  assert.deepEqual(await apply(db, { password }), EXPECTED);
  const installed = await snapshot(db);
  const ledger = new Set(installed.demo_seed_records);
  for (const [table, count] of Object.entries(EXPECTED)) {
    assert.equal(installed[table].length - baseline[table].length, count, table);
    const original = new Set(baseline[table]);
    for (const json of installed[table].filter(row => !original.has(row))) {
      const row = JSON.parse(json);
      const columns = compositeKeys[table];
      const key = columns ? JSON.stringify(columns.map(column => String(row[column]))) : String(row.id);
      // Users are global: their ownership is not tracked by the ledger, and the
      // seed deletes its own accounts by the deterministic fixture id only.
      if (table === 'users') {
        assert.ok(!ledger.has(JSON.stringify({ table_name: table, record_id: key })), `users: ${key}`);
        continue;
      }
      assert.ok(ledger.has(JSON.stringify({ table_name: table, record_id: key })), `${table}: ${key}`);
    }
  }

  assert.ok(Object.values(await apply(db, { password })).every(count => count === 0));
  assert.deepEqual(await snapshot(db), installed);

  const fixtureRows = Object.entries(installed).flatMap(([table, rows]) => {
    const original = new Set(baseline[table]);
    return rows.filter(row => !original.has(row)).map(row => ({ table, row: JSON.parse(row) }));
  });
  for (const { table, row } of fixtureRows) {
    for (const [column, value] of Object.entries(row)) {
      if (typeof value !== 'string' || ['password_hash', 'filename', 'storage_locator'].includes(column)) continue;
      // A dossier reference label copies the synthetic attachment filename; the
      // file extension is not a domain and the filename column is already excluded.
      if (table === 'handover_revision_refs' && column === 'label') continue;
      for (const domain of value.matchAll(/(?:[a-z0-9-]+\.)+[a-z]{2,}\b(?!@)/gi)) {
        assert.match(domain[0], /\.invalid$/i, value);
      }
    }
  }

  const sites = await db.all("SELECT * FROM sites WHERE code IN ('NL-IT-01', 'NL-UK-01') ORDER BY code");
  assert.deepEqual(sites.map(site => [site.code, site.jurisdiction, site.start_date, site.end_date]), [
    ['NL-IT-01', 'IT', '2026-09-07', '2027-02-27'], ['NL-UK-01', 'UK', '2026-09-14', '2027-03-06'],
  ]);
  for (const [index, site] of sites.entries()) {
    const siteRows = table => db.all(`SELECT * FROM ${table} WHERE site_id = ?`, site.id);
    const country = site.jurisdiction.toLowerCase();
    const other = index ? 'it' : 'uk';
    const members = await db.all(`SELECT u.email, m.role FROM site_members m JOIN users u ON u.id = m.user_id
      WHERE m.site_id = ?`, site.id);
    assert.deepEqual(Object.fromEntries(members.map(row => [row.email, row.role])), {
      [`owner.${country}@northline.invalid`]: 'owner', [`owner.${other}@northline.invalid`]: 'viewer',
      [`editor.${country}@northline.invalid`]: 'editor', [`verifier.${country}@northline.invalid`]: 'verifier',
      'viewer@northline.invalid': 'viewer',
      'viewer.schedule@northline.invalid': 'viewer', 'viewer.logistics@northline.invalid': 'viewer',
      'owner.delivery@northline.invalid': 'owner', 'owner.hse@northline.invalid': 'owner',
    });

    const wbs = await siteRows('project_structure');
    assert.equal(wbs.filter(node => node.parent_id === null).length, 10);
    assert.equal(wbs.filter(node => node.parent_id !== null).length, 14);
    assert.ok(wbs.every(node => node.planned_hours > 0 && node.planned_start < node.planned_finish && node.section && node.plc_area));
    const tasks = await siteRows('tasks');
    assert.deepEqual(new Set(tasks.map(row => row.status)), new Set(['todo', 'in_progress', 'to_verify', 'closed', 'blocked']));
    assert.equal(tasks.filter(row => row.kind === 'corrective').length, 2);
    for (const task of tasks) {
      assert.ok(task.executor_id && task.verifier_id && task.executor_id !== task.verifier_id);
      const events = await db.all('SELECT * FROM task_events WHERE task_id = ? ORDER BY at', task.id);
      assert.match(events[0].note, index ? /^Acceptance criterion:/ : /^Criterio di accettazione:/);
      assert.equal(events.at(-1).to_status, task.status);
      assert.ok(events.every((event, i) => i === 0 || event.from_status === events[i - 1].to_status));
      assert.equal(task.declared_at, events.find(event => event.action === 'submit')?.at ?? null);
      assert.equal(task.verified_at, events.find(event => event.action === 'verify')?.at ?? null);
      if (task.declared_at) assert.ok(task.declared_at > task.created_at);
      if (task.verified_at) assert.ok(task.verified_at > task.declared_at);
    }

    const diary = await siteRows('diary');
    const dates = diary.filter(row => row.shift === 'day').map(row => row.operational_date).sort();
    // The diary window is the 40 working days ending on the fallback reference
    // day (2026-11-19): no seeded work sits after the demo day.
    const reference = '2026-11-19';
    const jurisdiction = index ? 'UK' : 'IT';
    const start = workingDayBack(reference, 39, jurisdiction);
    const weekdays = [start];
    while (weekdays.length < 40) weekdays.push(nextWorkingDay(weekdays.at(-1), jurisdiction));
    assert.equal(weekdays.at(-1), reference);
    assert.deepEqual(dates, weekdays);
    assert.equal(diary.length, 44);
    const attachments = await siteRows('attachments');
    assert.deepEqual(attachments.filter(row => row.entity_type === 'diary').map(row => row.entity_id).sort(),
      diary.map(row => row.id).sort());
    const declaredObjects = new Map(declaredAttachmentObjects().map(object => [object.storageLocator, object]));
    for (const row of diary) {
      const attachment = attachments.find(item => item.entity_type === 'diary' && item.entity_id === row.id);
      const filename = `synthetic-${site.code}-${row.operational_date}-${row.shift}.pdf`;
      assert.equal(attachment.entity_type, 'diary');
      assert.equal(attachment.filename, filename);
      assert.equal(attachment.mime, 'application/pdf');
      assert.ok(!attachment.mime.startsWith('text/'), 'diary attachments are never text/plain');
      assert.equal(attachment.storage_locator, `synthetic/northline/${site.code}/diary/${filename}`);
      const object = declaredObjects.get(attachment.storage_locator);
      assert.ok(object, `declared object for ${attachment.storage_locator}`);
      const bytes = Buffer.from(object.sample);
      assert.equal(object.mime, 'application/pdf');
      assert.equal(bytes.subarray(0, 5).toString('latin1'), '%PDF-');
      assert.equal(attachment.size, bytes.length);
      assert.equal(attachment.content_sha256, createHash('sha256').update(bytes).digest('hex'));
      assert.equal(attachment.created_at, row.created_at);
    }
    const nights = diary.filter(row => row.shift === 'night');
    assert.equal(nights.length, 4);
    for (const night of nights) {
      assert.equal(night.time_zone, index ? 'Europe/London' : 'Europe/Rome');
      assert.equal(night.day_cutoff_time, '06:00');
      assert.equal(operationalDate(new Date(night.created_at), { timeZone: night.time_zone, cutoff: night.day_cutoff_time }), night.operational_date);
    }
    const employees = await siteRows('employees');
    const inventedSurnames = index
      ? 'Flintmere Coilfen Siltbrook Wakeforge Zelowik Drzewan Smolaryn Borzewik Copperquill Wirehurst Rzedlow Gridmarsh Nacrewharf Wrzosvek'
      : 'Tramagel Broccen Filorosso Spondiva Norcast Varosel Corbesc Muntesc Veltoluce Ramefitto Cernavel Datifilo Listarovo Palturel';
    assert.deepEqual(employees.map(row => row.last_name).sort(), inventedSurnames.split(' ').sort());
    assert.ok(employees.every(row => COMPANIES_BY_SITE[jurisdiction].includes(row.company)), 'employee company comes from the seeded companies');
    const attendance = await siteRows('work_days');
    assert.equal(attendance.length, 560);
    for (const employee of employees) {
      const rows = attendance.filter(row => row.employee_id === employee.id);
      assert.equal(new Set(rows.map(row => row.operational_date)).size, 40);
    }
    assert.equal(attendance.filter(row => row.shift === 'night' && row.finish_time < row.start_time).length, 12);
    assert.ok(attendance.some(row => row.work_time === 9));
    const bookings = await db.all(`SELECT b.hours, w.booked_hours, w.work_time FROM time_bookings b
      JOIN work_days w ON w.id = b.work_day_id WHERE b.site_id = ?`, site.id);
    assert.equal(bookings.length, 120);
    assert.ok(bookings.every(row => row.hours <= row.work_time));
    assert.ok(bookings.some(row => row.hours !== row.booked_hours));

    assert.equal((await siteRows('progress_types')).length, 3);
    assert.equal((await siteRows('site_progress_items')).length, 12);
    assert.equal((await siteRows('progress_entries')).length, 36);
    const binary = await db.all(`SELECT e.percent FROM progress_entries e JOIN progress_type_steps s ON s.id = e.progress_type_step_id
      JOIN progress_types t ON t.id = s.progress_type_id WHERE e.site_id = ? AND t.code = 'binary_pct'`, site.id);
    assert.deepEqual(binary.map(row => row.percent).sort(), [0, 0, 100, 100]);

    const corrections = await db.all(`SELECT t.kind FROM deviation_links l JOIN tasks t ON t.id = l.entity_id
      JOIN deviations d ON d.id = l.deviation_id WHERE d.site_id = ? AND t.site_id = d.site_id AND l.entity_type = 'task'`, site.id);
    assert.deepEqual(corrections.map(row => row.kind), ['corrective', 'corrective']);
    const events = await siteRows('hse_events');
    assert.deepEqual(events.map(row => row.type).sort(), [
      'accident', 'accident', 'near_miss', 'near_miss', 'near_miss', 'near_miss', 'observation', 'observation', 'observation', 'observation',
    ]);
    assert.ok((await siteRows('hse_assets')).every(row => row.template_code.startsWith(`${country}_`)));
    for (const inspection of await siteRows('hse_inspections')) {
      const checks = await db.all('SELECT * FROM hse_inspection_items WHERE inspection_id = ?', inspection.id);
      assert.equal(checks.length, 8);
      if (inspection.outcome === 'fail') assert.ok(checks.some(row => row.result === 'not_ok' && row.note.includes('DEV-05')));
    }
    const certs = (await siteRows('employee_certifications')).map(row => certificationStatus(row.expires_on, plan().referenceDay).status);
    assert.equal(certs.filter(status => status === 'expired').length, 3);
    assert.equal(certs.filter(status => status === 'expiring').length, 2);
    // H3-6d: the demo holds no structured medical certification.
    assert.ok((await siteRows('employee_certifications')).every(row => row.category !== 'medical'));
    const receipts = await db.all(`SELECT s.status, r.quantity_received, p.quantity_packed, r.note FROM shipment_receipts r
      JOIN shipments s ON s.id = r.shipment_id
      JOIN shipment_packages sp ON sp.shipment_id = s.id
      JOIN package_items p ON p.package_id = sp.package_id AND p.purchase_order_item_id = r.purchase_order_item_id
      WHERE s.site_id = ? ORDER BY s.status`, site.id);
    assert.deepEqual(receipts.map(row => [row.status, row.quantity_received, row.quantity_packed]),
      [['arrived', 6, 8], ['received', 12, 12]]);
    assert.match(receipts[0].note, index ? /dented/ : /ammaccato/);
  }

  await login(db, { email: 'owner.it@northline.invalid', password }, { limiter: createLoginLimiter() });
  await db.run('UPDATE sites SET location = ? WHERE id = ?', 'Zona simulata aggiornata', sites[0].id);
  const edited = await snapshot(db);
  assert.ok(Object.values(await apply(db, { password: randomBytes(24).toString('base64url') })).every(count => count === 0));
  assert.deepEqual(await snapshot(db), edited);

  await db.run(`INSERT INTO diary (id, site_id, operational_date, shift, created_at)
    VALUES ('pilot-extra-diary', ?, '2026-12-07', 'day', '2026-12-07T16:00:00.000Z')`, sites[0].id);
  const withExtra = await snapshot(db);
  await assert.rejects(reset(db), /foreign key/i);
  assert.deepEqual(await snapshot(db), withExtra);
  await db.run("DELETE FROM diary WHERE id = 'pilot-extra-diary'");
  assert.deepEqual(await reset(db), { ...EXPECTED, sessions: 1 });
  assert.deepEqual(await snapshot(db), baseline);
  assert.ok(Object.values(await reset(db)).every(count => count === 0));

  assert.deepEqual(await apply(db, { password }), EXPECTED);
  const beforeFittReset = await snapshot(db);
  assert.ok((await resetDemo(db)).removed > 0);
  const afterFittReset = await snapshot(db);
  const baselineLedger = new Set(baseline.demo_seed_records);
  for (const [table, rows] of Object.entries(beforeFittReset)) {
    const original = table === 'demo_seed_records' ? baselineLedger : new Set(baseline[table]);
    for (const row of rows.filter(row => !original.has(row))) {
      assert.ok(afterFittReset[table].includes(row), table);
    }
  }
  const restored = await db.all("SELECT id FROM sites WHERE code IN ('NL-IT-01', 'NL-UK-01') ORDER BY code");
  assert.deepEqual(restored.map(row => row.id), sites.map(site => site.id));
}));

const PLACE_KINDS = ['building', 'floor', 'zone', 'room'];

// installation days per site: NL-IT-01 keeps two replacements with successors.
test('Northline assets carry dated positions in slice-one places and NL-IT-01 records replacements', t => withDemoEnvironment(async () => {
  const db = await wbsDatabase(t, 'sqlite');
  await provisionDemoFixture(db);
  const password = randomBytes(24).toString('base64url');
  await apply(db, { password });

  const sites = await db.all("SELECT * FROM sites WHERE code IN ('NL-IT-01', 'NL-UK-01') ORDER BY code");
  for (const [index, site] of sites.entries()) {
    const isItaly = index === 0;
    const assets = await db.all('SELECT * FROM assets WHERE site_id = ? ORDER BY tag', site.id);
    assert.equal(assets.length, isItaly ? 18 : 16);
    const positions = await db.all('SELECT * FROM asset_positions WHERE site_id = ? ORDER BY asset_id, valid_from', site.id);
    assert.equal(positions.length, isItaly ? 21 : 19);
    assert.equal((await db.all('SELECT * FROM asset_replacements WHERE site_id = ?', site.id)).length, isItaly ? 2 : 0);

    assert.ok(assets.every(asset => asset.archived_at === null));
    assert.equal(new Set(assets.map(asset => asset.tag)).size, assets.length);
    assert.ok(new Set(assets.map(asset => asset.installed_on)).size >= 8, 'installation days follow area progress, not day zero');
    const places = new Map((await db.all('SELECT * FROM places WHERE site_id = ?', site.id))
      .map(place => [place.id, place]));
    const members = new Set((await db.all('SELECT user_id FROM site_members WHERE site_id = ?', site.id))
      .map(row => row.user_id));

    for (const asset of assets) {
      assert.match(asset.tag, /^NL-A-\d{2}$/);
      assert.ok(['installed', 'replaced'].includes(asset.status));
      assert.ok(asset.name && asset.category && asset.serial_number);
      assert.match(asset.serial_number, new RegExp(`-${site.jurisdiction}\\d{4}$`));
      assert.ok(asset.manufacturer && asset.model);
      assert.ok(asset.installed_on > site.start_date, 'assets arrive after mobilisation');
      assert.ok(asset.warranty_end > asset.warranty_start);
      assert.ok(asset.warranty_provider);
      const mine = positions.filter(position => position.asset_id === asset.id);
      assert.ok(mine.length >= 1, 'every asset has at least one position');
      assert.equal(mine.filter(position => position.valid_to == null).length,
        asset.status === 'installed' ? 1 : 0);
      assert.equal(mine[0].valid_from, `${asset.installed_on}T08:00:00.000Z`, 'position begins at installation');
    }

    for (const position of positions) {
      const place = places.get(position.place_id);
      assert.ok(place, 'position place belongs to the site');
      assert.ok(position.reason);
      assert.ok(members.has(position.created_by), 'position creator is a site member');
      if (position.valid_to != null) {
        assert.ok(position.valid_to > position.valid_from, 'valid_to never precedes valid_from');
      }
      const path = JSON.parse(position.recorded_path);
      assert.equal(path.at(-1).id, position.place_id);
      const chain = [];
      for (let node = place; node; node = node.parent_id ? places.get(node.parent_id) : null) {
        chain.unshift({ id: node.id, kind: node.kind, name: node.name });
      }
      assert.deepEqual(path, chain, 'recorded_path mirrors the place chain');
    }

    const replacements = await db.all('SELECT * FROM asset_replacements WHERE site_id = ?', site.id);
    for (const replacement of replacements) {
      const predecessor = assets.find(asset => asset.id === replacement.predecessor_id);
      const successor = assets.find(asset => asset.id === replacement.successor_id);
      assert.ok(predecessor && successor, 'replacement links stay inside the site register');
      assert.equal(predecessor.status, 'replaced');
      assert.equal(successor.status, 'installed');
      assert.ok(replacement.effective_at > `${predecessor.installed_on}T08:00:00.000Z`);
      assert.ok(successor.installed_on <= replacement.effective_at.slice(0, 10));
      assert.ok(replacement.reason);
      assert.ok(positions.some(position => position.asset_id === predecessor.id && position.valid_to === replacement.effective_at),
        'predecessor history closes at the replacement instant');
      const successorPosition = positions.find(position => position.asset_id === successor.id);
      assert.ok(successorPosition && successorPosition.valid_from === replacement.effective_at && successorPosition.valid_to == null,
        'successor holds the open position from the replacement instant');
    }
  }

  const movers = await db.all('SELECT asset_id FROM asset_positions GROUP BY asset_id HAVING COUNT(*) >= 2');
  assert.equal(movers.length, 6, 'three units per site carry a second dated position');

  const removed = await reset(db);
  assert.deepEqual([removed.assets, removed.asset_positions, removed.asset_replacements], [34, 40, 2]);
  for (const table of ['assets', 'asset_positions', 'asset_replacements']) {
    assert.equal(Number((await db.get(`SELECT COUNT(*) AS count FROM ${table}`)).count), 0);
  }
  const restored = await apply(db, { password });
  assert.deepEqual(Object.fromEntries(['assets', 'asset_positions', 'asset_replacements']
    .map(table => [table, restored[table]])),
    { assets: 34, asset_positions: 40, asset_replacements: 2 });
  assert.ok(Object.values(await apply(db, { password })).every(count => count === 0), 'second apply inserts nothing');
}));

test('Northline place hierarchy forms four levels without orphans or cycles, and links follow WBS work areas', t => withDemoEnvironment(async () => {
  const db = await wbsDatabase(t, 'sqlite');
  await provisionDemoFixture(db);
  const password = randomBytes(24).toString('base64url');
  const counts = await apply(db, { password });
  assert.equal(counts.places, 46);
  assert.equal(counts.wbs_place_links, 28);
  for (const [index, site] of (await db.all("SELECT * FROM sites WHERE code IN ('NL-IT-01', 'NL-UK-01') ORDER BY code")).entries()) {
    const places = await db.all('SELECT * FROM places WHERE site_id = ? ORDER BY name, id', site.id);
    assert.equal(places.length, 23);
    const kindCounts = {};
    for (const place of places) kindCounts[place.kind] = (kindCounts[place.kind] ?? 0) + 1;
    assert.deepEqual(kindCounts, { building: 2, floor: 3, zone: 5, room: 13 });
    const byId = new Map(places.map(place => [place.id, place]));
    const members = new Set((await db.all('SELECT user_id FROM site_members WHERE site_id = ?', site.id)).map(row => row.user_id));
    const names = new Set();
    const levels = [];
    const depth = place => {
      const seen = [place.id];
      let node = place;
      let level = 0;
      while (node.parent_id !== null) {
        const parent = byId.get(node.parent_id);
        assert.ok(parent, `orphan place: ${place.id}`);
        assert.ok(!seen.includes(node.parent_id), `cycle at place: ${place.id}`);
        assert.ok(PLACE_KINDS.indexOf(parent.kind) < PLACE_KINDS.indexOf(node.kind), `kind order at place: ${place.id}`);
        seen.push(node.parent_id);
        node = parent;
        level += 1;
      }
      levels.push(level);
      return level;
    };
    for (const place of places) {
      assert.ok(place.name, 'empty name');
      assert.ok(!names.has(place.name), `duplicate name: ${place.name}`);
      names.add(place.name);
      assert.ok(place.created_at && place.updated_at, 'place timestamps');
      assert.ok(members.has(place.created_by), 'place creator is a site member');
      assert.equal(place.archived_at, null);
      depth(place);
    }
    assert.deepEqual(new Set(levels), new Set([0, 1, 2, 3]));
    assert.deepEqual(places.filter(place => place.parent_id === null).map(place => [place.kind, place.name]).sort(), index
      ? [['building', 'Commissioning building'], ['building', 'Production building']]
      : [['building', 'Edificio collaudo'], ['building', 'Edificio produzione']]);

    const links = await db.all('SELECT * FROM wbs_place_links WHERE site_id = ?', site.id);
    assert.equal(links.length, 14);
    const wbs = new Set((await db.all('SELECT id FROM project_structure WHERE site_id = ?', site.id)).map(row => row.id));
    const linkPairs = new Set();
    for (const link of links) {
      assert.ok(wbs.has(link.wbs_id), 'link wbs outside site');
      assert.ok(byId.has(link.place_id), 'link place outside site');
      linkPairs.add(`${link.wbs_id}/${link.place_id}`);
      assert.equal(link.version, 1);
      assert.ok(link.valid_from, 'link valid_from');
      assert.equal(link.valid_to, null);
      assert.equal(link.ended_by, null);
      assert.equal(link.end_reason, null);
      assert.equal(link.provenance, 'explicit');
      assert.ok(link.reason, 'link reason');
      assert.ok(members.has(link.created_by), 'link creator is a site member');
      const chain = [];
      for (let node = byId.get(link.place_id); node; node = node.parent_id ? byId.get(node.parent_id) : null) {
        chain.unshift({ id: node.id, kind: node.kind, name: node.name });
      }
      assert.equal(JSON.parse(link.recorded_path).at(-1).id, link.place_id);
      assert.deepEqual(JSON.parse(link.recorded_path), chain);
    }
    assert.equal(linkPairs.size, 14);
  }
  const removed = await reset(db);
  assert.equal(removed.places, 46);
  assert.equal(removed.wbs_place_links, 28);
  assert.equal(Number((await db.get('SELECT COUNT(*) AS count FROM places')).count), 0);
  assert.equal(Number((await db.get('SELECT COUNT(*) AS count FROM wbs_place_links')).count), 0);
  const restored = await apply(db, { password });
  assert.equal(restored.places, 46);
  assert.equal(restored.wbs_place_links, 28);
  const reapplied = await apply(db, { password });
  assert.equal(reapplied.places, 0);
  assert.equal(reapplied.wbs_place_links, 0);
}));

// The module reads DEMO_REFERENCE_DAY when it is imported, so a test that needs
// two anchors imports it twice with a distinct query instead of reloading a
// process. The site ids and the fixture ids stay the same across the two builds
// because they hash the site code, not a day.
async function northlineAt(referenceDay, tag) {
  const previous = process.env.DEMO_REFERENCE_DAY;
  process.env.DEMO_REFERENCE_DAY = referenceDay;
  try {
    return await import(`../server/seed-northline.mjs?reference-day=${tag}`);
  } finally {
    if (previous === undefined) delete process.env.DEMO_REFERENCE_DAY;
    else process.env.DEMO_REFERENCE_DAY = previous;
  }
}

const shiftDay = (day, days) => {
  const date = new Date(`${day}T12:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
};

async function tableCounts(db) {
  return Object.fromEntries(await Promise.all(Object.keys(EXPECTED).map(async table =>
    [table, Number((await db.get(`SELECT COUNT(*) AS count FROM ${table}`)).count)])));
}

test('the reference day follows each site calendar and declares progress per site', t => withDemoEnvironment(async () => {
  const db = await wbsDatabase(t, 'sqlite');
  await provisionDemoFixture(db);
  const password = randomBytes(24).toString('base64url');
  const reference = '2026-12-08';
  const seeded = await northlineAt(reference, 'calendar-and-declarations');
  assert.deepEqual(await seeded.apply(db, { password }), EXPECTED);

  const expectations = [
    { code: 'NL-IT-01', jurisdiction: 'IT', start: '2026-11-02', end: '2026-12-29',
      anchorInCalendar: false, holidays: ['2026-12-08', '2026-12-25', '2026-12-26'],
      declareDay: '2026-11-10', decideDay: '2026-11-11' },
    { code: 'NL-UK-01', jurisdiction: 'UK', start: '2026-11-09', end: '2027-01-06',
      anchorInCalendar: true, holidays: ['2026-12-25', '2026-12-28', '2027-01-01'],
      declareDay: '2026-11-11', decideDay: '2026-11-12' },
  ];

  for (const expected of expectations) {
    const site = await db.get('SELECT * FROM sites WHERE code = ?', expected.code);
    const country = expected.jurisdiction.toLowerCase();
    // The diary window ends on the reference day (or the last working day
    // before it): no seeded work sits after the demo day.
    const windowEnd = isWorkingDay(reference, expected.jurisdiction) ? reference : workingDayBack(reference, 1, expected.jurisdiction);
    const windowStart = workingDayBack(windowEnd, 39, expected.jurisdiction);
    const diary = await db.all('SELECT * FROM diary WHERE site_id = ?', site.id);
    const diaryDays = diary.filter(row => row.shift === 'day');
    const dates = diaryDays.map(row => row.operational_date).sort();
    const expectedDates = [windowStart];
    while (expectedDates.length < 40) expectedDates.push(nextWorkingDay(expectedDates.at(-1), expected.jurisdiction));
    assert.equal(expectedDates.at(-1), windowEnd);
    assert.deepEqual(dates, expectedDates, `${expected.code}: diary working days`);
    assert.equal(new Set(dates).size, 40);
    assert.ok(dates[0] < reference && dates.at(-1) <= reference, `${expected.code}: window ends at the reference day`);
    assert.equal(dates.includes(reference), expected.anchorInCalendar, `${expected.code}: anchor day`);

    const attendance = await db.all('SELECT * FROM work_days WHERE site_id = ?', site.id);
    const employees = await db.all('SELECT * FROM employees WHERE site_id = ?', site.id);
    const scheduled = [...new Set([...diary.map(row => row.operational_date), ...attendance.map(row => row.operational_date)])];
    assert.ok(scheduled.every(day => isWorkingDay(day, expected.jurisdiction)), `${expected.code}: work on a non-working day`);
    const sundays = [];
    for (const date = new Date(`${windowStart}T12:00:00.000Z`); date <= new Date(`${windowEnd}T12:00:00.000Z`);
      date.setUTCDate(date.getUTCDate() + 1)) {
      if (date.getUTCDay() === 0) sundays.push(date.toISOString().slice(0, 10));
    }
    assert.ok(sundays.length > 0);
    for (const day of [...sundays, ...expected.holidays]) {
      assert.equal(diary.filter(row => row.operational_date === day).length, 0, `${expected.code}: diary on ${day}`);
      assert.equal(attendance.filter(row => row.operational_date === day).length, 0, `${expected.code}: work_days on ${day}`);
    }
    for (const holiday of expected.holidays) {
      assert.equal(isWorkingDay(holiday, expected.jurisdiction), false, `${holiday} is not a ${expected.jurisdiction} working day`);
    }
    if (!expected.anchorInCalendar) {
      assert.equal(diary.filter(row => row.operational_date === reference).length, 0,
        `${expected.code}: diary must stay empty on the Italian public holiday`);
    }

    assert.equal(employees.length, 14);
    assert.equal(attendance.length, 560);
    for (const employee of employees) {
      const rows = attendance.filter(row => row.employee_id === employee.id);
      assert.equal(rows.length, 40);
      assert.deepEqual(rows.map(row => row.operational_date).sort(), dates, `${expected.code}: attendance calendar`);
    }
    const nights = attendance.filter(row => row.shift === 'night');
    assert.equal(nights.length, 12);
    for (const row of attendance) {
      assert.ok(isWorkingDay(row.operational_date, expected.jurisdiction));
      assert.equal(row.open_hours, row.work_time - row.booked_hours);
      assert.ok(row.booked_hours === 0 || row.booked_hours === 6 || row.booked_hours === 7.5);
      if (row.shift === 'night') {
        assert.equal(row.start_time, '21:00:00');
        assert.equal(row.finish_time, '05:00:00');
        assert.equal(row.work_time, 8);
      } else {
        assert.equal(row.start_time, '06:00:00');
        assert.deepEqual([row.finish_time, row.work_time],
          row.finish_time === '15:00:00' ? ['15:00:00', 9] : ['14:00:00', 8]);
      }
    }
    assert.ok(attendance.some(row => row.shift === 'day' && row.finish_time === '15:00:00' && row.work_time === 9));
    for (const night of diary.filter(row => row.shift === 'night')) {
      assert.equal(night.created_at, `${shiftDay(night.operational_date, 1)}T03:00:00.000Z`);
      assert.equal(operationalDate(new Date(night.created_at), { timeZone: night.time_zone, cutoff: night.day_cutoff_time }),
        night.operational_date);
    }
    for (const day of diaryDays) {
      assert.equal(day.created_at, `${day.operational_date}T07:00:00.000Z`);
    }

    const editor = await db.get(`SELECT u.id FROM users u JOIN site_members m ON m.user_id = u.id
      WHERE m.site_id = ? AND u.email = ?`, site.id, `editor.${country}@northline.invalid`);
    const owner = await db.get(`SELECT u.id FROM users u JOIN site_members m ON m.user_id = u.id
      WHERE m.site_id = ? AND u.email = ?`, site.id, `owner.${country}@northline.invalid`);
    assert.ok(editor && owner && editor.id !== owner.id);
    const members = await db.all(`SELECT u.id, m.role FROM site_members m JOIN users u ON u.id = m.user_id
      WHERE m.site_id = ?`, site.id);
    const memberRoles = new Map(members.map(row => [row.id, row.role]));
    assert.equal(memberRoles.get(editor.id), 'editor');
    assert.equal(memberRoles.get(owner.id), 'owner');

    assert.equal((await db.all('SELECT * FROM time_bookings WHERE site_id = ?', site.id)).length, 120);
    const bookings = await db.all(`SELECT b.*, w.operational_date, w.shift, w.work_time, w.booked_hours
      FROM time_bookings b JOIN work_days w ON w.id = b.work_day_id WHERE b.site_id = ?`, site.id);
    assert.equal(bookings.length, 120);
    for (const booking of bookings) {
      assert.ok(booking.hours <= booking.work_time);
      assert.ok(booking.booked_hours <= booking.work_time);
      assert.ok(isWorkingDay(booking.operational_date, expected.jurisdiction));
      assert.equal(booking.created_by, editor.id);
      assert.equal(booking.created_at, booking.shift === 'night'
        ? `${shiftDay(booking.operational_date, 1)}T06:00:00.000Z`
        : `${booking.operational_date}T14:30:00.000Z`);
    }

    const declarations = await db.all('SELECT * FROM progress_declarations WHERE site_id = ?', site.id);
    assert.equal(declarations.length, 3);
    assert.deepEqual(new Set(declarations.map(row => row.state)), new Set(['declared', 'verified', 'rejected']));
    assert.equal(new Set(declarations.map(row => row.site_progress_item_id)).size, 3);
    const items = await db.all('SELECT * FROM site_progress_items WHERE site_id = ?', site.id);
    const itemById = new Map(items.map(item => [item.id, item]));
    const steps = await db.all(`SELECT s.site_progress_item_id, s.percent, s.updated_at, p.weight
      FROM site_progress_item_steps s
      JOIN site_progress_items i ON i.id = s.site_progress_item_id
      JOIN progress_type_steps p ON p.id = s.progress_type_step_id
      WHERE i.site_id = ?`, site.id);
    for (const declaration of declarations) {
      const item = itemById.get(declaration.site_progress_item_id);
      assert.ok(item, `${expected.code}: declaration item belongs to the site`);
      const itemSteps = steps.filter(step => step.site_progress_item_id === item.id);
      assert.ok(itemSteps.length > 0);
      const weighted = Math.round(itemSteps.reduce((sum, step) => sum + Number(step.percent) * Number(step.weight), 0) / 100);
      assert.equal(Number(declaration.declared_percent), weighted, `${expected.code}: declared percent matches progress steps`);
      const latestStep = Math.max(...itemSteps.map(step => Date.parse(step.updated_at)));
      assert.ok(latestStep < Date.parse(declaration.declared_at), `${expected.code}: declaration follows its progress steps`);
      assert.equal(declaration.declared_by, editor.id);
      assert.equal(declaration.created_at, declaration.declared_at);
      assert.ok(memberRoles.has(declaration.declared_by));
    }

    const bySource = new Map(declarations.map(row => [itemById.get(row.site_progress_item_id).source_row, row]));
    const verified = bySource.get(1);
    const awaiting = bySource.get(8);
    const rejected = bySource.get(3);
    assert.ok(verified && awaiting && rejected);
    assert.equal(verified.state, 'verified');
    assert.equal(Number(verified.declared_percent), 75);
    assert.equal(Number(verified.verified_percent), 75);
    assert.equal(verified.declared_by, editor.id);
    assert.equal(verified.verified_by, owner.id);
    assert.notEqual(verified.verified_by, verified.declared_by);
    assert.equal(Number(verified.version), 2);
    assert.equal(verified.declared_at, `${expected.declareDay}T09:00:00.000Z`);
    assert.equal(verified.verified_at, `${expected.decideDay}T11:00:00.000Z`);
    assert.equal(verified.updated_at, verified.verified_at);
    assert.equal(verified.note.length > 0, true);

    assert.equal(awaiting.state, 'declared');
    assert.equal(Number(awaiting.declared_percent), 75);
    assert.equal(awaiting.verified_percent, null);
    assert.equal(awaiting.verified_by, null);
    assert.equal(awaiting.verified_at, null);
    assert.equal(Number(awaiting.version), 1);
    assert.equal(awaiting.declared_at, `${expected.declareDay}T10:00:00.000Z`);
    assert.equal(awaiting.updated_at, awaiting.declared_at);

    assert.equal(rejected.state, 'rejected');
    assert.equal(Number(rejected.declared_percent), 35);
    assert.equal(rejected.verified_percent, null);
    assert.equal(rejected.verified_by, null);
    assert.equal(rejected.verified_at, null);
    assert.equal(Number(rejected.version), 2);
    assert.equal(rejected.declared_at, `${expected.declareDay}T10:30:00.000Z`);
    assert.equal(rejected.updated_at, `${expected.decideDay}T11:30:00.000Z`);
    assert.ok(rejected.updated_at > rejected.declared_at);

    const events = await db.all(`SELECT e.* FROM progress_declaration_events e
      JOIN progress_declarations d ON d.id = e.declaration_id WHERE d.site_id = ? ORDER BY e.declaration_id, e.version`, site.id);
    assert.equal(events.length, 5);
    assert.ok(events.every(event => event.site_id === site.id && memberRoles.has(event.actor_id)));
    for (const declaration of declarations) {
      const own = events.filter(event => event.declaration_id === declaration.id);
      assert.equal(own.length, declaration.state === 'declared' ? 1 : 2);
      assert.equal(Number(own[0].version), 1);
      assert.equal(own[0].event, 'declared');
      assert.equal(own[0].actor_id, editor.id);
      assert.equal(own[0].at, declaration.declared_at);
      assert.equal(own[0].from_percent, null);
      assert.equal(Number(own[0].to_percent), Number(declaration.declared_percent));
      assert.equal(own[0].note, declaration.note);
      if (declaration.state !== 'declared') {
        const decision = own[1];
        assert.equal(Number(decision.version), 2);
        assert.equal(decision.event, declaration.state);
        assert.equal(decision.actor_id, owner.id);
        assert.notEqual(decision.actor_id, declaration.declared_by);
        assert.equal(decision.at, declaration.updated_at);
        assert.ok(decision.at > declaration.declared_at);
        assert.equal(Number(decision.from_percent), Number(declaration.declared_percent));
        if (declaration.state === 'verified') {
          assert.equal(Number(decision.to_percent), Number(declaration.verified_percent));
        } else {
          assert.equal(decision.to_percent, null);
        }
        assert.ok(decision.note && decision.note.length >= 3);
      }
    }

    const audits = await db.all(`SELECT * FROM audit_events
      WHERE site_id = ? AND entity_type = 'progress_declaration' ORDER BY at, id`, site.id);
    assert.equal(audits.length, 5);
    assert.equal((await db.all('SELECT * FROM audit_events WHERE site_id = ?', site.id)).length, 5);
    assert.equal(audits.filter(row => row.action === 'create').length, 3);
    assert.equal(audits.filter(row => row.action === 'update').length, 2);
    assert.deepEqual(new Set(audits.map(row => row.entity_id)), new Set(declarations.map(row => row.id)));
    assert.ok(audits.every(row => memberRoles.has(row.actor)));
    for (const declaration of declarations) {
      const own = audits.filter(audit => audit.entity_id === declaration.id);
      assert.equal(own.length, declaration.state === 'declared' ? 1 : 2);
      const created = own.find(audit => audit.action === 'create');
      assert.ok(created);
      assert.equal(created.at, declaration.declared_at);
      assert.equal(created.actor, editor.id);
      assert.equal(JSON.parse(created.changes).note, `Declared ${Number(declaration.declared_percent)}%`);
      if (declaration.state !== 'declared') {
        const updated = own.find(audit => audit.action === 'update');
        assert.ok(updated);
        assert.equal(updated.at, declaration.updated_at);
        assert.equal(updated.actor, owner.id);
        const changes = JSON.parse(updated.changes);
        assert.deepEqual(changes.state, { from: 'declared', to: declaration.state });
        assert.match(changes.note, declaration.state === 'verified' ? /^Verified 75%$/ : /^Rejected: /);
      }
    }

    const statuses = await listProgressStatus(db, site.id, { id: owner.id }, { now: '2026-12-08T12:00:00.000Z' });
    assert.equal(statuses.length, 12);
    assert.equal(statuses.filter(status => status.state === 'undeclared').length, 9);
    const statusById = new Map(statuses.map(status => [status.site_progress_item_id, status]));
    for (const declaration of declarations) {
      const status = statusById.get(declaration.site_progress_item_id);
      assert.equal(status.state, declaration.state);
      assert.equal(status.declared_percent, Number(declaration.declared_percent));
      assert.equal(status.consolidated_percent,
        Number(declaration.state === 'verified' ? declaration.verified_percent : declaration.declared_percent));
      if (declaration.state === 'verified') {
        assert.equal(status.verified_percent, 75);
        assert.equal(status.verified_by, owner.id);
        assert.equal(status.verified_at, declaration.verified_at);
      } else {
        assert.equal(status.verified_percent, null);
        assert.equal(status.verified_by, null);
        assert.equal(status.verified_at, null);
      }
    }
  }
}));

test('Northline refuses apply and reset without explicit demo provisioning', async t => {
  const db = await wbsDatabase(t, 'sqlite');
  const baseline = await snapshot(db);
  await withDemoEnvironment(async () => {
    for (const operation of [apply, reset]) {
      await assert.rejects(operation(db), /marker is missing or invalid/);
    }
    assert.deepEqual(await snapshot(db), baseline);
    await provisionDemoFixture(db);
    delete process.env.APP_ENV;
    for (const operation of [apply, reset]) {
      await assert.rejects(operation(db), /requires APP_ENV=demo/);
    }
  });
  assert.deepEqual(await snapshot(db), baseline);
});

test('Northline inserts and resets through the PostgreSQL schema', t => withDemoEnvironment(async () => {
  const db = await wbsDatabase(t, 'pg');
  await provisionDemoFixture(db);
  assert.deepEqual(await apply(db), EXPECTED);
  assert.ok(Object.values(await apply(db)).every(count => count === 0));
  assert.deepEqual(await reset(db), { ...EXPECTED, sessions: 0 });
  assert.equal(Number((await db.get('SELECT COUNT(*) AS count FROM sites')).count), 0);
}));

// `INSERT ... ON CONFLICT DO NOTHING` never returns a row that already exists,
// so an earlier apply, a partial reset or a restored database used to leave the
// seed's own rows out of the ledger. The reconciliation report then chased them
// as unregistered fixtures. Adoption is by the deterministic dataset key only,
// never by a business code or by existence.
const business = ({ demo_seed_records, ...rest }) => rest;
const ledgerCount = async (db, ...tables) => Number((await db.get(
  `SELECT COUNT(*) AS count FROM demo_seed_records WHERE table_name IN (${tables.map(() => '?').join(', ')})`,
  ...tables)).count);
const expectedRegistration = dataset => Object.fromEntries([...dataset]
  .map(([table, rows]) => [table, table === 'users' ? 0 : rows.length]));

for (const driver of ['sqlite', 'pg']) {
  const engine = driver === 'sqlite' ? 'SQLite' : isPg ? 'PostgreSQL' : 'PGlite';
  test(`${engine} Northline apply and --register-existing complete the ledger of pre-existing rows`, t => withDemoEnvironment(async () => {
    const fixture = driver === 'pg' && isPg ? await openTestDb() : null;
    if (fixture) t.after(fixture.close);
    const db = fixture?.db ?? await wbsDatabase(t, driver);
    await provisionDemoFixture(db);
    const password = randomBytes(24).toString('base64url');
    const dataset = buildDataset();

    assert.deepEqual(await apply(db, { password }), EXPECTED);
    for (const [table, rows] of dataset) {
      // Users are global: their ownership is not in the ledger (see `globalTables`).
      assert.equal(await ledgerCount(db, table), table === 'users' ? 0 : rows.length, `${table} ledger entries`);
      assert.equal(await ledgerCount(db, northlineLedgerPrefix + table), table === 'users' ? 0 : rows.length,
        `${table} ownership entries`);
    }
    const installed = await snapshot(db);

    // A second apply inserts nothing and neither loses nor duplicates an entry.
    assert.ok(Object.values(await apply(db, { password })).every(count => count === 0));
    assert.deepEqual(await snapshot(db), installed);

    // A database seeded before the rule has the rows but not the ledger.
    await db.run('DELETE FROM demo_seed_records');
    assert.deepEqual(await registerExisting(db), expectedRegistration(dataset));
    for (const [table, rows] of dataset) {
      assert.equal(await ledgerCount(db, table), table === 'users' ? 0 : rows.length, table);
    }
    assert.deepEqual(business(await snapshot(db)), business(installed));

    // Idempotent: a second run adds no key and changes no row.
    const filled = await snapshot(db);
    assert.deepEqual(await registerExisting(db), expectedRegistration(dataset));
    assert.deepEqual(await snapshot(db), filled);

    // The apply itself is the same repair: a partial reset that kept the rows
    // must not leave them unregistered.
    await db.run('DELETE FROM demo_seed_records WHERE table_name IN (?, ?, ?, ?)',
      'sites', northlineLedgerPrefix + 'sites', 'site_members', northlineLedgerPrefix + 'site_members');
    assert.ok(Object.values(await apply(db, { password })).every(count => count === 0));
    assert.equal(await ledgerCount(db, 'sites'), dataset.get('sites').length);
    assert.equal(await ledgerCount(db, 'site_members'), dataset.get('site_members').length);

    // Reset still removes exactly the same rows, and reset+apply reproduces them.
    await reset(db);
    for (const table of Object.keys(EXPECTED)) {
      assert.equal(Number((await db.get(`SELECT COUNT(*) AS count FROM ${table}`)).count), 0, table);
    }
    assert.equal(await ledgerCount(db, 'sites', 'users', northlineLedgerPrefix + 'sites'), 0);
    assert.deepEqual(await apply(db, { password }), EXPECTED);
  }));
}

test('a real visitor is never registered and survives a demo reset and apply', t => withDemoEnvironment(async () => {
  const db = await wbsDatabase(t, 'sqlite');
  await provisionDemoFixture(db);
  const password = randomBytes(24).toString('base64url');
  await apply(db, { password });
  const site = await db.get("SELECT id FROM sites WHERE code = 'NL-IT-01'");
  const visitor = randomUUID();
  const membership = JSON.stringify([site.id, visitor]);
  await db.run(`INSERT INTO users (id, email, name, password_algo, password_hash, created_at)
    VALUES (?, 'visitor@example.com', 'Synthetic visitor', 'scrypt', 'synthetic-visitor-not-a-login', '2026-11-01T08:00:00.000Z')`,
  visitor);
  await db.run("INSERT INTO site_members (site_id, user_id, role) VALUES (?, ?, 'demo_user')", site.id, visitor);

  await registerExisting(db);
  await apply(db, { password });
  assert.equal(await ledgerCount(db, 'users', northlineLedgerPrefix + 'users'), 0);
  assert.equal(Number((await db.get('SELECT COUNT(*) AS count FROM demo_seed_records WHERE record_id IN (?, ?)',
    visitor, membership)).count), 0, 'the visitor or their membership was adopted');

  const ref = (table, recordId) => createHash('sha256').update(JSON.stringify([table, recordId])).digest('hex');
  const report = await classifyUnregistered(db);
  const members = report.tables.find(group => group.table === 'site_members');
  assert.equal(members.ownership, 'ledger');
  assert.ok(members.rows.some(row => row.ref === ref('site_members', membership)),
    'the real membership is still visible as an unregistered row');
  const accounts = report.tables.find(group => group.table === 'users');
  assert.equal(accounts.ownership, 'global-untracked');
  assert.equal(accounts.anomalyCount, 0);
  assert.ok(accounts.rows.some(row => row.ref === ref('users', visitor)), 'the visitor stays visible in the report');

  // The nightly demo reset preserves site shells, so the visitor and their
  // membership survive while the fixture ledger is rewritten.
  await resetAndApply(db);
  await apply(db, { password });
  assert.equal(Number((await db.get('SELECT COUNT(*) AS count FROM site_members WHERE user_id = ?', visitor)).count), 1);
  assert.equal(Number((await db.get('SELECT COUNT(*) AS count FROM users WHERE id = ?', visitor)).count), 1);
  assert.equal(Number((await db.get('SELECT COUNT(*) AS count FROM demo_seed_records WHERE record_id IN (?, ?)',
    visitor, membership)).count), 0);
}));

test('a deliberately unregistered dataset row is still an anomaly and the apply repairs it', t => withDemoEnvironment(async () => {
  const db = await wbsDatabase(t, 'sqlite');
  await provisionDemoFixture(db);
  const password = randomBytes(24).toString('base64url');
  await apply(db, { password });
  const [task] = buildDataset().get('tasks');
  await db.run('DELETE FROM demo_seed_records WHERE table_name IN (?, ?) AND record_id = ?',
    'tasks', northlineLedgerPrefix + 'tasks', task.id);

  const report = await classifyUnregistered(db);
  const tasks = report.tables.find(group => group.table === 'tasks');
  assert.equal(tasks.ownership, 'ledger');
  assert.ok(tasks.count >= 1);
  assert.equal(tasks.anomalyCount, tasks.count, 'the report keeps its teeth');
  const ref = createHash('sha256').update(JSON.stringify(['tasks', fixtureRecordId('tasks', task)])).digest('hex');
  assert.ok(tasks.rows.some(row => row.ref === ref), 'the stripped row is reported');

  assert.ok(Object.values(await apply(db, { password })).every(count => count === 0));
  const repaired = (await classifyUnregistered(db)).tables.find(group => group.table === 'tasks');
  assert.equal(repaired.anomalyCount, 0);
}));

test('the Northline CLI backfills an already seeded SQLite database without changing its rows', t => withDemoEnvironment(async () => {
  const directory = await mkdtemp(join(tmpdir(), 'sa-northline-ledger-'));
  const file = join(directory, 'demo.db');
  const fixture = await openSqliteTestDb(file);
  t.after(async () => {
    await fixture.close();
    await rm(directory, { recursive: true, force: true });
  });
  await provisionDemoFixture(fixture.db);
  await apply(fixture.db, { password: randomBytes(24).toString('base64url') });
  const rows = await snapshot(fixture.db);
  await fixture.db.run('DELETE FROM demo_seed_records');

  const env = { ...process.env, APP_ENV: 'demo', DB_DRIVER: 'sqlite', DATA_DIR: file };
  delete env.DATABASE_URL;
  const run = () => spawnSync(process.execPath, ['server/seed-northline.mjs', '--register-existing'], { env, encoding: 'utf8' });
  const first = run();
  assert.equal(first.status, 0, first.stderr);
  const result = JSON.parse(first.stdout);
  assert.equal(result.registered.sites, EXPECTED.sites);
  assert.equal(result.registered.site_members, EXPECTED.site_members);
  assert.equal(result.registered.users, 0);
  const second = run();
  assert.equal(second.status, 0, second.stderr);
  assert.deepEqual(JSON.parse(second.stdout), result);

  for (const [table, entries] of buildDataset()) {
    assert.equal(await ledgerCount(fixture.db, table), table === 'users' ? 0 : entries.length, table);
  }
  assert.deepEqual(business(await snapshot(fixture.db)), business(rows));
}));

test('the Northline CLI reset-apply is atomic when the password is invalid', t => withDemoEnvironment(async () => {
  const directory = await mkdtemp(join(tmpdir(), 'sa-northline-atomic-reset-'));
  const file = join(directory, 'demo.db');
  const fixture = await openSqliteTestDb(file);
  t.after(async () => {
    await fixture.close();
    await rm(directory, { recursive: true, force: true });
  });
  await provisionDemoFixture(fixture.db);
  await apply(fixture.db, { password: randomBytes(24).toString('base64url') });
  const before = await snapshot(fixture.db);

  const result = spawnSync(process.execPath, ['server/seed-northline.mjs', '--reset-apply'], {
    env: { ...process.env, APP_ENV: 'demo', DB_DRIVER: 'sqlite', DATABASE_URL: '', DATA_DIR: file, NORTHLINE_SEED_PASSWORD: '' },
    encoding: 'utf8',
  });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Invalid NORTHLINE_SEED_PASSWORD/);
  assert.deepEqual(await snapshot(fixture.db), before, 'a failed reset-apply removed committed fixture rows');

  const rebuilt = spawnSync(process.execPath, ['server/seed-northline.mjs', '--reset-apply'], {
    env: { ...process.env, APP_ENV: 'demo', DB_DRIVER: 'sqlite', DATABASE_URL: '', DATA_DIR: file, NORTHLINE_SEED_PASSWORD: 'synthetic-valid-password' },
    encoding: 'utf8',
  });
  assert.equal(rebuilt.status, 0, rebuilt.stderr);
  assert.deepEqual(JSON.parse(rebuilt.stdout).inserted, { ...EXPECTED, sites: 0, users: 0 });
  assert.deepEqual(await snapshot(fixture.db), before, 'atomic reset-apply changed the generated rows');
}));

test('a restored database adopts existing task events during apply', t => withDemoEnvironment(async () => {
  const db = await wbsDatabase(t, 'sqlite');
  await provisionDemoFixture(db);
  const password = randomBytes(24).toString('base64url');
  await apply(db, { password });
  await db.run("DELETE FROM demo_seed_records WHERE table_name IN ('task_events', 'northline:task_events')");
  const counts = await apply(db, { password });
  assert.equal(counts.task_events, 0, 'no event is reinserted');
  const events = (await classifyUnregistered(db)).tables.find(group => group.table === 'task_events');
  assert.equal(events.anomalyCount, 0, 'the stored events are registered again');
}));

const attachmentStream = text => (async function* gen() { yield Buffer.from(text); })();

test('attachment materialisation uploads the bytes the fixtures declare and verifies their hash', async () => {
  const calls = [];
  const objects = [
    { sample: '%PDF-1.4\n% synthetic diary attachment\n%%EOF\n', storageLocator: 'synthetic/northline/NL-IT-01/diary/a.pdf', mime: 'application/pdf' },
  ];
  const expected = createHash('sha256').update(objects[0].sample).digest('hex');
  const storage = {
    async put(key, body, { mime, sha256 }) { calls.push({ key, text: body.toString('utf8'), mime, sha256 }); },
    async get() { throw new Error('should not read an object that was just created'); },
  };
  const persistedSha256 = new Map([[objects[0].storageLocator, expected]]);
  const result = await materialiseAttachmentObjects({ storage, objects, persistedSha256 });
  assert.deepEqual(result, { created: 1, existing: 0, skipped: 0 });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].sha256, expected);
  assert.equal(calls[0].mime, 'application/pdf');
  assert.equal(calls[0].text, objects[0].sample);
});

test('attachment materialisation refuses a row whose stored checksum drifted from the fixture', async () => {
  const objects = [{ sample: 'body\n', storageLocator: 'synthetic/northline/NL-IT-01/quality/x.txt', mime: 'text/plain' }];
  const storage = { async put() { throw new Error('must not upload a drifted fixture'); }, async get() { return attachmentStream(''); } };
  const persistedSha256 = new Map([['synthetic/northline/NL-IT-01/quality/x.txt', 'deadbeef']]);
  await assert.rejects(
    () => materialiseAttachmentObjects({ storage, objects, persistedSha256 }),
    /drifted from the seed sample/);
});

test('attachment materialisation accepts an identical existing object and refuses different bytes', async () => {
  const objects = [{ sample: 'body\n', storageLocator: 'synthetic/northline/NL-IT-01/quality/x.txt', mime: 'text/plain' }];
  const conflict = code => Object.assign(new Error('storage'), { code });

  const identical = {
    async put() { throw conflict('STORAGE_CONFLICT'); },
    async get() { return attachmentStream('body\n'); },
  };
  const present = new Map([[objects[0].storageLocator, createHash('sha256').update('body\n').digest('hex')]]);
  assert.deepEqual(await materialiseAttachmentObjects({ storage: identical, objects, persistedSha256: present }),
    { created: 0, existing: 1, skipped: 0 });

  const different = {
    async put() { throw conflict('STORAGE_CONFLICT'); },
    async get() { return attachmentStream('other bytes\n'); },
  };
  await assert.rejects(() => materialiseAttachmentObjects({ storage: different, objects, persistedSha256: present }),
    /different bytes/);

  const broken = { async put() { throw conflict('STORAGE_UNAVAILABLE'); }, async get() { return attachmentStream(''); } };
  await assert.rejects(() => materialiseAttachmentObjects({ storage: broken, objects, persistedSha256: present }),
    /storage/);
});

test('attachment materialisation writes nothing when reset removed the rows', async () => {
  const objects = [{ sample: 'body\n', storageLocator: 'synthetic/northline/NL-IT-01/quality/gone.txt', mime: 'text/plain' }];
  let writes = 0;
  const storage = { async put() { writes += 1; }, async get() { throw new Error('no read expected'); } };
  const result = await materialiseAttachmentObjects({ storage, objects, persistedSha256: new Map() });
  assert.deepEqual(result, { created: 0, existing: 0, skipped: 1 });
  assert.equal(writes, 0);
});

test('every seeded attachment row declares exactly its own storage object', () => {
  const dataset = buildDataset();
  const declared = declaredAttachmentLocators();
  const attachmentRows = dataset.get('attachments') ?? [];
  const rows = attachmentRows.map(row => row.storage_locator);
  assert.ok(rows.length > 0, 'the fixture must declare attachments');
  assert.equal(declared.length, rows.length,
    'each attachment row must declare one object, otherwise the demo shows a file that cannot open');
  assert.equal(new Set(declared).size, declared.length, 'declared locators must be unique');
  assert.deepEqual([...declared].sort(), [...rows].sort(),
    'declared locators must match the attachment rows exactly, not merely in number');
  const objects = new Map(declaredAttachmentObjects().map(object => [object.storageLocator, object]));
  for (const row of attachmentRows) {
    const object = objects.get(row.storage_locator);
    assert.ok(object, `declared object for ${row.storage_locator}`);
    const bytes = Buffer.from(object.sample);
    assert.equal(object.mime, row.mime);
    assert.equal(row.size, bytes.length, `${row.storage_locator} size matches its declared bytes`);
    assert.equal(row.content_sha256, createHash('sha256').update(bytes).digest('hex'),
      `${row.storage_locator} hash matches its declared bytes`);
  }
});

test('every Northline diary attachment is a deterministic PDF the diary allowlist accepts', () => {
  const first = buildDataset();
  const firstRows = first.get('attachments').filter(row => row.entity_type === 'diary');
  const firstObjects = new Map(declaredAttachmentObjects().map(object => [object.storageLocator, object]));
  const second = buildDataset();
  const secondObjects = new Map(declaredAttachmentObjects().map(object => [object.storageLocator, object]));
  assert.equal(firstRows.length, 88, 'one attachment per diary entry and night/trial entry');
  for (const row of firstRows) {
    assert.ok(row.mime === 'application/pdf' || /^image\//.test(row.mime),
      `diary attachment ${row.storage_locator} must be a PDF or image`);
    assert.notEqual(row.mime, 'text/plain');
    assert.equal(row.mime, 'application/pdf');
    assert.match(row.filename, /\.pdf$/);
    assert.match(row.storage_locator, /^synthetic\/northline\/NL-(?:IT|UK)-01\/diary\/.+\.pdf$/);
    assert.ok(row.storage_locator.endsWith(`/diary/${row.filename}`));
    const object = firstObjects.get(row.storage_locator);
    assert.ok(object, `declared PDF object for ${row.storage_locator}`);
    const bytes = Buffer.from(object.sample);
    assert.equal(object.mime, 'application/pdf');
    assert.equal(bytes.subarray(0, 5).toString('latin1'), '%PDF-');
    assert.match(bytes.subarray(-16).toString('latin1'), /%%EOF\s*$/);
    const tail = bytes.subarray(-64).toString('latin1');
    const declared = Number(/startxref\s+(\d+)\s+%%EOF\s*$/.exec(tail)?.[1]);
    assert.ok(Number.isInteger(declared) && declared > 0, `${row.storage_locator} declares a numeric startxref`);
    assert.equal(bytes.subarray(declared, declared + 5).toString('latin1'), 'xref\n',
      `${row.storage_locator} startxref points at the xref table`);
    assert.equal(row.size, bytes.length);
    assert.equal(row.content_sha256, createHash('sha256').update(bytes).digest('hex'));
    const again = secondObjects.get(row.storage_locator);
    assert.ok(again, `declared PDF object on the second build for ${row.storage_locator}`);
    assert.equal(again.mime, object.mime);
    assert.deepEqual(Buffer.from(again.sample), bytes, `${row.storage_locator} is byte-deterministic`);
  }
});

// Representative rows from the revision before the national-calendar grid:
// the same site windows and reference day, but day() was the raw weekday grid
// anchored 35 days after the site start, attendance covered 20 days per
// employee and asset positions were keyed by those old timestamps. CI checks
// out shallow history, so the old shape is simulated through the public
// dataset and ledger instead of checking out an older revision.
const OLD_NORTHLINE_DIARY_OFFSET = 35;

// F-05 regression: the seeded window is reference-relative. For any
// DEMO_REFERENCE_DAY no booked hour, diary entry or progress stamp sits after
// the reference day, task due dates mix overdue and upcoming work, the row
// counts stay the same as the anchor build, and a second apply is idempotent.
test('the seed window follows the reference day with no future booked work', t => withDemoEnvironment(async () => {
  const db = await wbsDatabase(t, 'sqlite');
  await provisionDemoFixture(db);
  const password = randomBytes(24).toString('base64url');

  for (const reference of ['2026-12-22', '2027-03-10']) {
    const seeded = await northlineAt(reference, `f05-window-${reference}`);
    const counts = await seeded.apply(db, { password });
    assert.deepEqual(counts, EXPECTED, `reference ${reference}: row counts changed`);

    for (const site of await db.all('SELECT * FROM sites')) {
      const jurisdiction = site.code.endsWith('UK-01') ? 'UK' : 'IT';
      const maxWork = await db.get('SELECT MAX(operational_date) AS max FROM work_days WHERE site_id = ?', site.id);
      const maxDiary = await db.get('SELECT MAX(operational_date) AS max FROM diary WHERE site_id = ?', site.id);
      const maxBooking = await db.get('SELECT MAX(created_at) AS max FROM time_bookings');
      const maxProgress = await db.get('SELECT MAX(recorded_at) AS max FROM progress_entries');
      assert.ok(maxWork.max <= reference, `${site.code}: work_days after the reference day (${maxWork.max})`);
      assert.ok(maxDiary.max <= reference, `${site.code}: diary after the reference day (${maxDiary.max})`);
      assert.ok(maxBooking.max.slice(0, 10) <= reference, `${site.code}: time bookings after the reference day`);
      assert.ok(maxProgress.max.slice(0, 10) <= reference, `${site.code}: progress stamps after the reference day`);

      const dueDates = (await db.all('SELECT due_date FROM tasks WHERE site_id = ?', site.id)).map(row => row.due_date);
      assert.ok(dueDates.some(day => day < reference), `${site.code}: no overdue task at ${reference}`);
      assert.ok(dueDates.some(day => day >= reference), `${site.code}: no upcoming task at ${reference}`);

      const windowEnd = isWorkingDay(reference, jurisdiction) ? reference : workingDayBack(reference, 1, jurisdiction);
      const windowStart = workingDayBack(windowEnd, 39, jurisdiction);
      const dates = (await db.all('SELECT DISTINCT operational_date AS d FROM diary WHERE site_id = ? AND shift = ?', site.id, 'day'))
        .map(row => row.d).sort();
      assert.equal(dates[0], windowStart, `${site.code}: window start is 39 working days before the reference`);
      assert.equal(dates.at(-1), windowEnd, `${site.code}: window ends at the reference day`);
      assert.ok(dates.every(day => isWorkingDay(day, jurisdiction)), `${site.code}: diary on a non-working day`);
    }

    assert.deepEqual(await seeded.apply(db, { password }), Object.fromEntries(Object.keys(EXPECTED).map(key => [key, 0])),
      `reference ${reference}: second apply is not idempotent`);
    await seeded.reset(db);
  }
}));
