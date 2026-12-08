import { provisionDemoFixture, withDemoEnvironment } from './helpers/demo-seed.mjs';
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { createLoginLimiter, login } from '../server/auth.mjs';
import { certificationStatus } from '../server/certifications.mjs';
import { operationalDate } from '../server/operational-day.mjs';
import { createNcr } from '../server/quality.mjs';
import { compositeKeys } from '../server/demo-seed-registry.mjs';
import { apply as applyDemo, reset as resetDemo } from '../server/seed-demo.mjs';
import { apply, plan, reset } from '../server/seed-northline.mjs';
import { wbsDatabase } from './helpers/wbs.mjs';

const EXPECTED = {
  sites: 2, users: 11, site_members: 18, project_structure: 48, tasks: 36, task_events: 88, diary: 88, attachments: 118,
  progress_types: 6, progress_type_steps: 10, site_progress_items: 24, site_progress_item_steps: 40, progress_entries: 72,
  employees: 28, work_days: 560, time_bookings: 120, employee_certifications: 32,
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
};

async function snapshot(db) {
  const tables = [...Object.keys(EXPECTED), 'sessions', 'audit_events', 'demo_seed_records'];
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

test('Northline rows are coherent and reapply/reset preserve the five existing demo sites', t => withDemoEnvironment(async () => {
  const db = await wbsDatabase(t, 'sqlite');
  await provisionDemoFixture(db);
  await applyDemo(db);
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
      assert.ok(ledger.has(JSON.stringify({ table_name: table, record_id: key })), `${table}: ${key}`);
    }
  }

  assert.ok(Object.values(await apply(db, { password })).every(count => count === 0));
  assert.deepEqual(await snapshot(db), installed);

  const fixtureRows = Object.entries(installed).flatMap(([table, rows]) => {
    const original = new Set(baseline[table]);
    return rows.filter(row => !original.has(row)).map(row => JSON.parse(row));
  });
  for (const row of fixtureRows) {
    for (const [column, value] of Object.entries(row)) {
      if (typeof value !== 'string' || ['password_hash', 'filename', 'storage_locator'].includes(column)) continue;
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
    const start = index ? '2026-10-19' : '2026-10-12';
    const end = index ? '2026-12-11' : '2026-12-04';
    const weekdays = [];
    for (const date = new Date(start); date <= new Date(end); date.setUTCDate(date.getUTCDate() + 1)) {
      if (date.getUTCDay() % 6 !== 0) weekdays.push(date.toISOString().slice(0, 10));
    }
    assert.deepEqual(dates, weekdays);
    assert.equal(diary.length, 44);
    const attachments = await siteRows('attachments');
    assert.deepEqual(attachments.filter(row => row.entity_type === 'diary').map(row => row.entity_id).sort(),
      diary.map(row => row.id).sort());
    for (const row of diary) {
      const attachment = attachments.find(item => item.entity_type === 'diary' && item.entity_id === row.id);
      const filename = `synthetic-${site.code}-${row.operational_date}-${row.shift}.txt`;
      const sample = `${filename}\n${row.actual}\n`;
      assert.equal(attachment.entity_type, 'diary');
      assert.equal(attachment.filename, filename);
      assert.equal(attachment.mime, 'text/plain');
      assert.equal(attachment.size, Buffer.byteLength(sample));
      assert.equal(attachment.content_sha256, createHash('sha256').update(sample).digest('hex'));
      assert.equal(attachment.storage_locator, `synthetic/northline/${site.code}/diary/${filename}`);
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
    assert.ok(employees.every(row => / — (simulazione|simulation)$/.test(row.company)));
    const attendance = await siteRows('work_days');
    for (const employee of employees) {
      const rows = attendance.filter(row => row.employee_id === employee.id);
      assert.equal(new Set(rows.map(row => row.operational_date)).size, 20);
    }
    assert.equal(attendance.filter(row => row.shift === 'night' && row.finish_time < row.start_time).length, 12);
    assert.ok(attendance.some(row => row.work_time === 9));
    const bookings = await db.all(`SELECT b.hours, w.booked_hours, w.work_time FROM time_bookings b
      JOIN work_days w ON w.id = b.work_day_id WHERE b.site_id = ?`, site.id);
    assert.equal(bookings.length, 60);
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
    assert.equal(certs.filter(status => status === 'expiring').length, 3);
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

// PR #229 made the fixture dates follow DEMO_REFERENCE_DAY but left the cleanup
// keyed on the dataset being written, so an anchor change stranded the rows the
// previous day had created. asset_positions keys on (asset_id, valid_from): the
// second open position then hit `asset_positions_open` and the apply rolled back,
// which is what the hosted demo reported. The two tests below are the regression.
test('an apply at a later reference day replaces the stored fixture instead of colliding', t => withDemoEnvironment(async () => {
  const db = await wbsDatabase(t, 'sqlite');
  await provisionDemoFixture(db);
  const password = randomBytes(24).toString('base64url');
  const november = await northlineAt('2026-11-19', 'anchor-november');
  assert.deepEqual(await november.apply(db, { password }), EXPECTED);
  const before = await tableCounts(db);
  const earliest = async table => (await db.get(`SELECT MIN(operational_date) AS first FROM ${table}`)).first;
  const novemberDays = { diary: await earliest('diary'), work_days: await earliest('work_days') };

  const december = await northlineAt('2026-12-08', 'anchor-december');
  await december.apply(db, { password });

  assert.deepEqual(await tableCounts(db), before, 'the anchor change changed a table count');
  for (const table of ['asset_positions', 'assets', 'documents', 'quality_ncrs', 'work_days']) {
    assert.equal(before[table], EXPECTED[table], `${table} count after the first apply`);
  }
  // The invariant the partial unique index enforces: one open position per asset.
  assert.equal(Number((await db.get(`SELECT COUNT(*) AS count FROM (
    SELECT asset_id FROM asset_positions WHERE valid_to IS NULL GROUP BY asset_id HAVING COUNT(*) > 1)`)).count),
  0, 'an asset kept two open positions across the anchor change');
  // The stored rows are rebuilt for the new day instead of surviving the move.
  const moved = 19; // 2026-11-19 to 2026-12-08
  for (const table of ['diary', 'work_days']) {
    assert.equal(await earliest(table), shiftDay(novemberDays[table], moved), `${table} kept the old day`);
  }
  assert.equal((await db.get("SELECT start_date FROM sites WHERE code = 'NL-IT-01'")).start_date,
    shiftDay('2026-09-07', moved), 'the site window kept the old day');
  // Memberships are not fixture rows to replace. Counting them is not enough, because
  // the apply recreates the seeded ones: the point is a visitor who was granted access.
  const visitor = randomUUID();
  const site = await db.get("SELECT id FROM sites WHERE code = 'NL-IT-01'");
  await db.run("INSERT INTO users (id, email, name, password_algo, password_hash, created_at) VALUES (?, 'visitor@example.com', 'Synthetic visitor', 'scrypt', 'synthetic-visitor-not-a-login', '2026-11-01T08:00:00.000Z')", visitor);
  await db.run("INSERT INTO site_members (site_id, user_id, role) VALUES (?, ?, 'demo_user')", site.id, visitor);
  await december.apply(db, { password });
  assert.equal(Number((await db.get('SELECT COUNT(*) AS count FROM site_members WHERE user_id = ?', visitor)).count),
    1, 'the anchor change dropped a visitor membership');
  await db.run('DELETE FROM site_members WHERE user_id = ?', visitor);
  await db.run('DELETE FROM users WHERE id = ?', visitor);

  // And the move has to converge: going back to the first day must give the same
  // fixture the first apply produced, not a mixture of the two.
  await november.apply(db, { password });
  assert.deepEqual(await tableCounts(db), before, 'returning to the first day left a mixed fixture');
  for (const table of ['diary', 'work_days']) {
    assert.equal(await earliest(table), novemberDays[table], `${table} did not return to the first day`);
  }

  // The same scope must also clear rows a later day wrote, whatever day the
  // module that runs the reset was built on: an operator whose checkout still
  // has the default anchor can still reset the moved demo.
  const cleared = await november.reset(db);
  assert.equal(cleared.assets, EXPECTED.assets);
  for (const table of ['asset_positions', 'assets', 'documents', 'quality_ncrs', 'work_days']) {
    assert.equal(Number((await db.get(`SELECT COUNT(*) AS count FROM ${table}`)).count), 0, `${table} survived a reset`);
  }
}));

// P1 of the review: a revision a person added to a seeded document is evidence,
// not fixture data. Deleting the head would take the revision through
// `document_revisions.document_id ON DELETE CASCADE`, so the rebuild keeps the
// head, reports it and leaves its previous dates in place.
test('an apply at a later reference day keeps a seeded document that received a user revision', t => withDemoEnvironment(async () => {
  const db = await wbsDatabase(t, 'sqlite');
  await provisionDemoFixture(db);
  const password = randomBytes(24).toString('base64url');
  const november = await northlineAt('2026-11-19', 'revision-november');
  assert.deepEqual(await november.apply(db, { password }), EXPECTED);

  const document = await db.get(`SELECT d.id, d.site_id, d.created_at, d.current_revision_id, r.created_by
    FROM documents d JOIN document_revisions r ON r.id = d.current_revision_id
    WHERE d.site_id = (SELECT id FROM sites WHERE code = 'NL-IT-01')
    ORDER BY d.id LIMIT 1`);
  const revision = randomUUID();
  await db.run(`INSERT INTO document_revisions (id, document_id, site_id, seq, label, title, created_at, created_by)
    VALUES (?, ?, ?, 99, 'U.01', 'Synthetic user revision', '2026-11-25T10:00:00.000Z', ?)`,
  revision, document.id, document.site_id, document.created_by);

  const december = await northlineAt('2026-12-08', 'revision-december');
  const summary = await december.apply(db, { password });

  assert.equal(Number((await db.get('SELECT COUNT(*) AS count FROM document_revisions WHERE id = ?', revision)).count), 1,
    'the anchor change dropped a revision a person added');
  assert.deepEqual(summary.kept.documents, [document.id], 'the summary did not report the kept document');
  const kept = await db.get('SELECT created_at, current_revision_id FROM documents WHERE id = ?', document.id);
  assert.equal(kept.created_at, document.created_at, 'the kept document lost its previous dates');
  assert.equal(kept.current_revision_id, document.current_revision_id);
}));

// P2 of the review: the counter is the register's numbering history. A record a
// person created survives the rebuild, so walking the counter back to the
// fixture value would hand its number to the next record.
test('an apply at a later reference day keeps the NCR number a user record already took', t => withDemoEnvironment(async () => {
  const db = await wbsDatabase(t, 'sqlite');
  await provisionDemoFixture(db);
  const password = randomBytes(24).toString('base64url');
  const november = await northlineAt('2026-11-19', 'counter-november');
  await november.apply(db, { password });
  const site = await db.get("SELECT id FROM sites WHERE code = 'NL-IT-01'");
  const editor = await db.get(`SELECT u.id, u.email FROM users u JOIN site_members m ON m.user_id = u.id
    WHERE m.site_id = ? AND m.role = 'editor'`, site.id);
  const input = { site_id: site.id, title: 'Synthetic user nonconformance', description: 'Synthetic description',
    severity: 'low', responsible_company_name: 'Synthetic company' };
  const first = await createNcr(db, input, editor);
  assert.equal(first.number, 7);

  const december = await northlineAt('2026-12-08', 'counter-december');
  await december.apply(db, { password });

  const counter = await db.get('SELECT last_number FROM quality_ncr_counters WHERE site_id = ?', site.id);
  assert.equal(Number(counter.last_number), 7, 'the rebuild walked the NCR counter back');
  const second = await createNcr(db, input, editor);
  assert.equal(second.number, 8, 'the next NCR reused a number a user record already took');
  assert.notEqual(second.number, first.number);
}));

// P1 of round 3: `tasks` was not a register head, so the delete took a seeded
// task and every event under it — including the event a person added. The event
// is what keeps the task. Its record survives, and the fixture events of that
// task are still rebuilt for the new day instead of being duplicated, because
// `task_events` is keyed by (task_id, at, action) and the day moved.
test('an apply at a later reference day keeps a seeded task that received a user event', t => withDemoEnvironment(async () => {
  const db = await wbsDatabase(t, 'sqlite');
  await provisionDemoFixture(db);
  const password = randomBytes(24).toString('base64url');
  const november = await northlineAt('2026-11-19', 'task-event-november');
  await november.apply(db, { password });

  const task = await db.get(`SELECT t.id, t.created_at FROM tasks t
    WHERE t.site_id = (SELECT id FROM sites WHERE code = 'NL-IT-01')
    ORDER BY t.id LIMIT 1`);
  // Work resumed from a block is not an event the seed writes for this task, and
  // the seed owns no id for it: only the ledger entry it records at insert time
  // marks its own rows.
  await db.run(`INSERT INTO task_events (task_id, at, actor, from_status, to_status, note, action)
    VALUES (?, '2026-11-25T09:00:00.000Z', 'Synthetic person', 'blocked', 'in_progress',
      'Synthetic event a person added', 'resume')`, task.id);
  const userEvent = await db.get(`SELECT id FROM task_events
    WHERE task_id = ? AND at = '2026-11-25T09:00:00.000Z'`, task.id);

  const december = await northlineAt('2026-12-08', 'task-event-december');
  const summary = await december.apply(db, { password });

  assert.equal(Number((await db.get('SELECT COUNT(*) AS count FROM task_events WHERE id = ?', userEvent.id)).count), 1,
    'the rebuild dropped an event a person added');
  assert.ok((summary.kept?.tasks ?? []).includes(task.id), 'the summary did not report the kept task');
  assert.equal((await db.get('SELECT created_at FROM tasks WHERE id = ?', task.id)).created_at, task.created_at,
    'the kept task lost its previous dates');
  // The fixture events of the kept task are rewritten for the new day rather
  // than the task being left without them.
  assert.equal(Number((await db.get(`SELECT COUNT(*) AS count FROM task_events
    WHERE task_id = ? AND action = 'create'`, task.id)).count), 1,
    'the kept task was left without the events the seed writes for it');
  // The only row above the plan is the one a person added: the fixture events of
  // the kept task were rebuilt, not duplicated by them.
  assert.equal(Number((await db.get('SELECT COUNT(*) AS count FROM task_events')).count), EXPECTED.task_events + 1,
    'the kept task ended up with two generations of fixture events');
}));

// P2 of round 3: a row a person created in a register is neither in the plan nor
// in the ledger, so the fixpoint never examined it and the seeded place it names
// went away under it: `FOREIGN KEY constraint failed`, and the whole rebuild
// rolled back. The surviving rows of the register tables seed the fixpoint now.
test('an apply at a later reference day keeps the seeded place a user NCR names', t => withDemoEnvironment(async () => {
  const db = await wbsDatabase(t, 'sqlite');
  await provisionDemoFixture(db);
  const password = randomBytes(24).toString('base64url');
  const november = await northlineAt('2026-11-19', 'ncr-place-november');
  await november.apply(db, { password });
  const site = await db.get("SELECT id FROM sites WHERE code = 'NL-IT-01'");
  const editor = await db.get(`SELECT u.id, u.email FROM users u JOIN site_members m ON m.user_id = u.id
    WHERE m.site_id = ? AND m.role = 'editor'`, site.id);
  const place = await db.get('SELECT id, name FROM places WHERE site_id = ? ORDER BY id LIMIT 1', site.id);
  const ncr = await createNcr(db, { site_id: site.id, title: 'Synthetic user nonconformance',
    description: 'Synthetic description', severity: 'low', responsible_company_name: 'Synthetic company',
    place_id: place.id }, editor);

  const december = await northlineAt('2026-12-08', 'ncr-place-december');
  const summary = await december.apply(db, { password });

  assert.equal((await db.get('SELECT place_id FROM quality_ncrs WHERE id = ?', ncr.id))?.place_id, place.id,
    'the rebuild dropped the NCR a person created');
  assert.equal(Number((await db.get('SELECT COUNT(*) AS count FROM places WHERE id = ?', place.id)).count), 1,
    'the rebuild deleted the seeded place a user record names');
  assert.ok((summary.kept?.places ?? []).includes(place.id), 'the summary did not report the kept place');
  assert.ok((summary.kept?.quality_ncrs ?? []).includes(ncr.id), 'the summary did not report the kept NCR');
}));

// The safety property behind the rebuild: a second apply at the day the stored
// fixture already carries changes nothing at all, which is what keeps the demo
// from rewriting identifiers on every deploy.
test('a second apply at the same reference day leaves the fixture untouched', t => withDemoEnvironment(async () => {
  const db = await wbsDatabase(t, 'sqlite');
  await provisionDemoFixture(db);
  const password = randomBytes(24).toString('base64url');
  await (await northlineAt('2026-11-19', 'idempotent-november')).apply(db, { password });
  const december = await northlineAt('2026-12-08', 'idempotent-december');
  await december.apply(db, { password });
  const counts = await tableCounts(db);
  assert.deepEqual(counts, EXPECTED, 'the rebuilt fixture does not match the plan');
  const settled = await snapshot(db);

  assert.ok(Object.values(await december.apply(db, { password })).every(count => count === 0),
    'a second apply inserted rows at the day the fixture already carries');
  assert.deepEqual(await snapshot(db), settled);
  assert.deepEqual(await tableCounts(db), counts);
}));

// The reported failure was on PostgreSQL, where the driver hands a timestamp
// column back as a Date: the ownership entry the ledger wrote for an asset
// position then carries that readable form instead of the ISO instant. This
// case keeps the rebuild path honest on that dialect, not only on SQLite.
test('the reference day change also replaces the fixture on the PostgreSQL schema', t => withDemoEnvironment(async () => {
  const db = await wbsDatabase(t, 'pg');
  await provisionDemoFixture(db);
  const password = randomBytes(24).toString('base64url');
  const november = await northlineAt('2026-11-19', 'pg-anchor-november');
  await november.apply(db, { password });
  const before = await tableCounts(db);
  const december = await northlineAt('2026-12-08', 'pg-anchor-december');
  await december.apply(db, { password });

  assert.deepEqual(await tableCounts(db), before);
  assert.equal(Number((await db.get(`SELECT COUNT(*) AS count FROM (
    SELECT asset_id FROM asset_positions WHERE valid_to IS NULL GROUP BY asset_id HAVING COUNT(*) > 1)`)).count),
  0, 'an asset kept two open positions across the anchor change');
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
