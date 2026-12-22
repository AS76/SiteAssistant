// Slice 1 of the Northline demo seed: ITP points and punch items.
// These tests pin the fixture shape, deterministic event versions, the
// append-only reset path and the two exception rules that read these registers.
import { provisionDemoFixture, withDemoEnvironment } from './helpers/demo-seed.mjs';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { test } from 'node:test';
import { apply, plan, reset } from '../server/seed-northline.mjs';
import { computeExceptions } from '../server/exceptions.mjs';
import { listItpPoints } from '../server/itp.mjs';
import { listPunchItems } from '../server/punch-list.mjs';
import { wbsDatabase } from './helpers/wbs.mjs';

const EXPECTED_COUNTS = {
  registry_companies: 8, registry_teams: 6,
  itp_points: 18, itp_point_events: 48, punch_items: 12, punch_item_events: 34,
};

async function seed(t, { password = randomBytes(24).toString('base64url') } = {}) {
  const db = await wbsDatabase(t, 'sqlite');
  await provisionDemoFixture(db);
  await apply(db, { password });
  return { db, password };
}

test('Northline seeds ITP points and events in every status with coherent versions',
  t => withDemoEnvironment(async () => {
    const { db } = await seed(t);
    const referenceEnd = `${plan().referenceDay}T23:59:59.999Z`;
    for (const site of await db.all("SELECT * FROM sites WHERE code IN ('NL-IT-01', 'NL-UK-01') ORDER BY code")) {
      const members = new Set((await db.all('SELECT user_id FROM site_members WHERE site_id = ?', site.id))
        .map(row => row.user_id));
      const points = await db.all('SELECT * FROM itp_points WHERE site_id = ? ORDER BY code', site.id);
      assert.equal(points.length, 9);
      assert.deepEqual(new Set(points.map(row => row.status)),
        new Set(['planned', 'ready', 'verified', 'released', 'rejected']));
      assert.deepEqual(new Set(points.map(row => row.type)), new Set(['hold', 'witness']));
      assert.ok(points.every(row => members.has(row.created_by)));

      const declarations = await db.all('SELECT site_progress_item_id FROM progress_declarations WHERE site_id = ?', site.id);
      const declaredItems = new Set(declarations.map(row => row.site_progress_item_id));
      let blockingOnUndeclared = 0;
      for (const point of points) {
        assert.ok(point.title.trim() && point.acceptance_criteria.trim());
        assert.ok(members.has(point.created_by));
        if (point.type === 'hold') {
          assert.ok(point.site_progress_item_id, 'a hold always names a progress item');
          const item = await db.get('SELECT id FROM site_progress_items WHERE id = ? AND site_id = ?',
            point.site_progress_item_id, site.id);
          assert.ok(item, 'the hold progress item belongs to the site');
          if (point.status !== 'released' && !declaredItems.has(point.site_progress_item_id)) {
            blockingOnUndeclared += 1;
          }
        }
        if (point.place_id) {
          assert.ok(await db.get('SELECT id FROM places WHERE id = ? AND site_id = ?',
            point.place_id, site.id), 'the point place belongs to the site');
        }
        if (point.document_revision_id) {
          const revision = await db.get(`SELECT r.id, d.site_id FROM document_revisions r
            JOIN documents d ON d.id = r.document_id WHERE r.id = ?`, point.document_revision_id);
          assert.equal(revision?.site_id, site.id, 'the point revision belongs to the site');
        }
        const events = await db.all('SELECT * FROM itp_point_events WHERE point_id = ? ORDER BY version', point.id);
        assert.ok(events.length >= 1);
        assert.equal(events[0].event, 'created');
        assert.deepEqual(events.map(row => row.version), events.map((_, index) => index + 1));
        assert.equal(Number(point.version), events.length);
        assert.equal(point.updated_at, events.at(-1).at);
        for (const event of events) {
          assert.ok(members.has(event.actor_id), 'ITP event actor is a site member');
          assert.ok(event.at <= referenceEnd, 'ITP events stay within the seeded story');
          if (['verified', 'released', 'rejected', 'waived'].includes(event.event)) {
            assert.notEqual(event.actor_id, point.created_by, 'creator never verifies or releases the point');
          }
        }
        if (['rejected', 'waived'].includes(events.at(-1).event)) assert.ok(events.at(-1).note);
        if (point.status === 'released') {
          assert.ok(point.released_by && point.released_at);
          if (point.type === 'hold') {
            assert.ok(point.verified_by && point.verified_at, 'released holds keep their verified evidence');
            const wir = await db.get(`SELECT status FROM quality_wirs WHERE itp_point_id = ? AND site_id = ?
              ORDER BY created_at DESC, id DESC LIMIT 1`, point.id, site.id);
            assert.ok(wir && ['passed', 'closed'].includes(wir.status),
              'a released hold has its latest linked WIR passed or closed');
          }
        }
        if (point.status === 'verified') assert.ok(point.verified_by && point.verified_at);
        if (point.status === 'rejected') assert.ok(point.rejected_by && point.rejected_at);
      }
      assert.ok(blockingOnUndeclared >= 1, 'at least one unreleased hold blocks an undeclared progress item');

      // WIRs naming a seeded ITP code are linked to the seeded point.
      const linked = await db.all(`SELECT w.itp_point_code, w.itp_point_id, p.code
        FROM quality_wirs w LEFT JOIN itp_points p ON p.id = w.itp_point_id AND p.site_id = w.site_id
        WHERE w.site_id = ?`, site.id);
      assert.ok(linked.some(row => row.itp_point_id && row.code === row.itp_point_code));
      for (const row of linked) {
        if (row.itp_point_id) assert.equal(row.code, row.itp_point_code);
      }
    }
  }));

test('Northline seeds punch items in every status with independent verification and responsibilities',
  t => withDemoEnvironment(async () => {
    const { db } = await seed(t);
    const referenceEnd = `${plan().referenceDay}T23:59:59.999Z`;
    for (const site of await db.all("SELECT * FROM sites WHERE code IN ('NL-IT-01', 'NL-UK-01') ORDER BY code")) {
      const members = new Set((await db.all('SELECT user_id FROM site_members WHERE site_id = ?', site.id))
        .map(row => row.user_id));
      const items = await db.all('SELECT * FROM punch_items WHERE site_id = ? ORDER BY requested_at, id', site.id);
      assert.equal(items.length, 6);
      assert.deepEqual(new Set(items.map(row => row.status)),
        new Set(['open', 'in_progress', 'resolved', 'verified', 'closed', 'rejected']));
      assert.deepEqual(new Set(items.map(row => row.severity)),
        new Set(['blocking', 'major', 'minor']));
      assert.ok(items.some(row => row.severity === 'blocking' && row.status === 'open'));
      assert.ok(items.some(row => row.severity === 'blocking' && row.status === 'in_progress'));
      assert.ok(items.some(row => row.severity === 'major' && row.status === 'resolved'));
      assert.ok(items.some(row => row.severity === 'major' && row.status === 'verified'));
      assert.ok(items.some(row => row.severity === 'minor' && row.status === 'closed'));
      assert.ok(items.some(row => row.severity === 'minor' && row.status === 'rejected'));

      const blockingOpen = await db.get(`SELECT p.id FROM punch_items p
        JOIN places pl ON pl.id = p.place_id AND pl.site_id = p.site_id
        WHERE p.site_id = ? AND p.severity = 'blocking' AND p.status = 'open'
          AND p.place_id IS NOT NULL AND pl.kind = 'room'`, site.id);
      assert.ok(blockingOpen, 'a blocking open item sits on a place room reserved for the handover area');

      for (const item of items) {
        assert.ok(item.title.trim() && item.description.trim());
        assert.ok(members.has(item.created_by));
        assert.ok(Boolean(item.place_id) !== Boolean(item.asset_id), 'exactly one area reference');
        assert.ok(Boolean(item.responsible_team_id) !== Boolean(item.responsible_company_id),
          'exactly one responsible reference');
        if (item.place_id) {
          assert.ok(await db.get('SELECT id FROM places WHERE id = ? AND site_id = ?', item.place_id, site.id));
        }
        if (item.asset_id) {
          assert.ok(await db.get('SELECT id FROM assets WHERE id = ? AND site_id = ?', item.asset_id, site.id));
        }
        if (item.responsible_team_id) {
          assert.ok(await db.get('SELECT id FROM registry_teams WHERE id = ? AND site_id = ?',
            item.responsible_team_id, site.id));
        }
        if (item.responsible_company_id) {
          assert.ok(await db.get('SELECT id FROM registry_companies WHERE id = ? AND site_id = ?',
            item.responsible_company_id, site.id));
        }
        const events = await db.all('SELECT * FROM punch_item_events WHERE item_id = ? ORDER BY version', item.id);
        assert.ok(events.length >= 1);
        assert.equal(events[0].event, 'created');
        assert.deepEqual(events.map(row => row.version), events.map((_, index) => index + 1));
        assert.equal(Number(item.version), events.length);
        assert.equal(item.updated_at, events.at(-1).at);
        for (const event of events) {
          assert.ok(members.has(event.actor_id), 'punch event actor is a site member');
          assert.ok(event.at <= referenceEnd, 'punch events stay within the seeded story');
        }
        if (item.status === 'resolved') {
          assert.ok(item.resolved_by && item.resolved_at && item.resolution_note);
          assert.equal(item.verified_by, null);
        }
        if (item.status === 'verified') {
          assert.ok(item.resolved_by && item.resolved_at && item.resolution_note);
          assert.ok(item.verified_by && item.verified_at);
          assert.notEqual(item.verified_by, item.resolved_by);
          assert.equal(item.closed_by, null);
        }
        if (item.status === 'closed') {
          assert.ok(item.resolved_by && item.verified_by && item.closed_by);
          assert.notEqual(item.verified_by, item.resolved_by);
          assert.notEqual(item.closed_by, item.resolved_by);
          assert.equal(item.closed_at, item.updated_at);
        }
        if (item.status === 'rejected') {
          assert.ok(item.rejected_by && item.rejected_at && item.rejection_note);
          assert.equal(item.rejection_note, events.at(-1).note);
        }
      }
    }
  }));

test('Northline ITP and punch registers read through the module routes and exception rules with the reference clock',
  t => withDemoEnvironment(async () => {
    const { db } = await seed(t);
    const referenceDay = plan().referenceDay;
    const now = `${referenceDay}T12:00:00.000Z`;
    const referenceEnd = `${referenceDay}T23:59:59.999Z`;
    for (const site of await db.all("SELECT * FROM sites WHERE code IN ('NL-IT-01', 'NL-UK-01') ORDER BY code")) {
      const country = site.jurisdiction.toLowerCase();
      const owner = await db.get('SELECT * FROM users WHERE email = ?', `owner.${country}@northline.invalid`);
      assert.equal((await listItpPoints(db, site.id, owner)).length, 9);
      assert.equal((await listPunchItems(db, site.id, owner)).length, 6);

      const itpRule = await computeExceptions(db, { id: owner.id },
        { site_id: site.id, rule: 'itp_hold_blocking' }, { now });
      assert.equal(itpRule.sites[0].operationalDate, referenceDay);
      const itp = itpRule.rules[0];
      assert.equal(itp.status, 'ok');
      assert.equal(itp.count, 3);
      assert.equal(itp.freshness, now);
      assert.deepEqual(new Set(itp.items.map(item => item.status)), new Set(['planned', 'ready', 'rejected']));
      assert.ok(itp.items.every(item => item.ruleId === 'itp_hold_blocking' && item.siteId === site.id));
      assert.ok(itp.items.every(item => item.occurredAt <= referenceEnd));
      const rejected = itp.items.find(item => item.status === 'rejected');
      assert.ok(rejected.ageKind === 'since_rejected' && rejected.urgency === 'critical');

      const punchRule = await computeExceptions(db, { id: owner.id },
        { site_id: site.id, rule: 'punch_blocking_open' }, { now });
      const punch = punchRule.rules[0];
      assert.equal(punch.status, 'ok');
      assert.equal(punch.count, 2);
      assert.equal(punch.freshness, now);
      assert.deepEqual(new Set(punch.items.map(item => item.status)), new Set(['open', 'in_progress']));
      assert.ok(punch.items.every(item => item.ruleId === 'punch_blocking_open' && item.siteId === site.id));
      assert.ok(punch.items.every(item => item.urgency === 'critical'));
      assert.ok(punch.items.some(item => item.status === 'open' && item.meta.areaKind === 'place'
        && item.meta.inPublishedHandover === true),
        'the published handover dossier covers the Line 1 blocking punch area');
      assert.ok(punch.items.some(item => item.status === 'in_progress' && item.meta.areaKind === 'asset'
        && item.meta.inPublishedHandover === false),
        'an asset outside the published dossier keeps the plain punch perimeter');
      assert.ok(punch.items.every(item => Number.isInteger(item.ageDays) && item.ageDays > 3));
    }
  }));

test('Northline ITP and punch counts are idempotent and reset cleanly', t => withDemoEnvironment(async () => {
  const { db, password } = await seed(t);
  for (const [table, count] of Object.entries(EXPECTED_COUNTS)) {
    assert.equal(Number((await db.get(`SELECT COUNT(*) AS count FROM ${table}`)).count), count, table);
  }
  const reapplied = await apply(db, { password: randomBytes(24).toString('base64url') });
  assert.ok(Object.values(reapplied).every(count => count === 0), 'reapply inserts nothing');

  const removed = await reset(db);
  for (const [table, count] of Object.entries(EXPECTED_COUNTS)) {
    assert.equal(removed[table], count, `${table} reset count`);
    assert.equal(Number((await db.get(`SELECT COUNT(*) AS count FROM ${table}`)).count), 0,
      `${table} empty after reset`);
  }
  const restored = await apply(db, { password });
  for (const [table, count] of Object.entries(EXPECTED_COUNTS)) {
    assert.equal(restored[table], count, `${table} reset-apply count`);
  }
}));
