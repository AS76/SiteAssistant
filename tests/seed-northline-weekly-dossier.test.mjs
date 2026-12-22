// Slice 2 of the Northline demo seed: weekly commitments and PPC, the published
// handover dossier, and the narrative coverage of the seven exception rules.
import { provisionDemoFixture, withDemoEnvironment } from './helpers/demo-seed.mjs';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { test } from 'node:test';
import {
  apply, declaredAttachmentObjects, materialiseAttachmentObjects, plan, reset, resetAndApply,
} from '../server/seed-northline.mjs';
import { computeExceptions } from '../server/exceptions.mjs';
import { getCommitment, getWeekPpc, listCommitments, publishWeek } from '../server/weekly-commitments.mjs';
import { weekStart } from '../server/operational-day.mjs';
import { handoverContentHash } from '../server/handover-dossiers.mjs';
import { exportZipChunks, prepareHandoverExport } from '../server/handover-export.mjs';
import { MemoryObjectStorage } from './helpers/object-storage.mjs';
import { readZipStore } from './helpers/zip.mjs';
import { wbsDatabase } from './helpers/wbs.mjs';

const WEEKLY_COUNTS = {
  weekly_commitments: 10,
  weekly_commitment_snapshots: 2,
  weekly_commitment_snapshot_items: 6,
  weekly_commitment_events: 26,
};
const HANDOVER_COUNTS = {
  handover_dossiers: 2,
  handover_dossier_revisions: 2,
  handover_revision_refs: 8,
};

const addDays = (day, days) => {
  const date = new Date(`${day}T12:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
};

async function seed(t) {
  const db = await wbsDatabase(t, 'sqlite');
  await provisionDemoFixture(db);
  const password = randomBytes(24).toString('base64url');
  await apply(db, { password });
  return { db, password };
}

let imports = 0;

// The dataset is built at module load, so a rebuild under another reference
// day is a second instance of the module.
async function northlineAt(day) {
  const previous = process.env.DEMO_REFERENCE_DAY;
  process.env.DEMO_REFERENCE_DAY = day;
  try {
    imports += 1;
    return await import(`../server/seed-northline.mjs?weekly-dossier=${imports}`);
  } finally {
    if (previous === undefined) delete process.env.DEMO_REFERENCE_DAY;
    else process.env.DEMO_REFERENCE_DAY = previous;
  }
}

const northlineSites = db => db.all(
  "SELECT * FROM sites WHERE code IN ('NL-IT-01', 'NL-UK-01') ORDER BY code");
const siteOwner = (db, site) => db.get('SELECT * FROM users WHERE email = ?',
  `owner.${site.jurisdiction.toLowerCase()}@northline.invalid`);

test('Northline seeds commitments in every status with coherent events and a published PPC week',
  t => withDemoEnvironment(async () => {
    const { db, password } = await seed(t);
    const referenceDay = plan().referenceDay;
    const now = `${referenceDay}T12:00:00.000Z`;
    const referenceEnd = `${referenceDay}T23:59:59.999Z`;
    t.mock.timers.enable({ apis: ['Date'], now: new Date(now) });
    for (const site of await northlineSites(db)) {
      const owner = await siteOwner(db, site);
      const commitments = await db.all(
        'SELECT * FROM weekly_commitments WHERE site_id = ? ORDER BY created_at, id', site.id);
      assert.equal(commitments.length, 5);
      assert.deepEqual(new Set(commitments.map(row => row.status)),
        new Set(['proposto', 'preso', 'mantenuto', 'mancato', 'annullato']));
      const open = commitments.find(row => row.status === 'preso');
      assert.ok(open, 'a taken commitment is still open');
      assert.ok(open.taken_by_id && open.taken_at && open.promised_day);
      assert.equal(open.closed_at, null);
      const missed = commitments.find(row => row.status === 'mancato');
      assert.equal(missed.status_reason_code, 'to_determine');
      assert.equal(missed.status_reason_note, null);
      assert.ok(missed.closed_by_id && missed.closed_at);
      const kept = commitments.find(row => row.status === 'mantenuto');
      assert.equal(kept.confirmation_admissible, 1);
      assert.ok(kept.confirmed_by_id && kept.confirmed_at && kept.confirmation_source);
      assert.notEqual(kept.confirmed_by_id, kept.taken_by_id);
      assert.notEqual(kept.closed_by_id, kept.taken_by_id);
      const cancelled = commitments.find(row => row.status === 'annullato');
      assert.equal(cancelled.status_reason_code, 'materials');

      const expectedLast = new Map([
        ['proposto', 'proposed'], ['preso', 'taken'], ['mantenuto', 'kept'],
        ['mancato', 'missed'], ['annullato', 'cancelled'],
      ]);
      for (const commitment of commitments) {
        assert.ok(commitment.result.trim() && commitment.criterion.trim());
        const events = await db.all(
          'SELECT * FROM weekly_commitment_events WHERE commitment_id = ? ORDER BY at, id', commitment.id);
        assert.equal(events[0].action, 'proposed');
        assert.equal(events.at(-1).action, expectedLast.get(commitment.status));
        assert.equal(events.length, Number(commitment.version));
        assert.ok(events.every(event => event.at <= referenceEnd));
        assert.equal(commitment.updated_at, events.at(-1).at);
        for (let index = 1; index < events.length; index++) {
          assert.equal(events[index].from_status, events[index - 1].to_status);
        }
        const detail = await getCommitment(db, site.id, commitment.id, owner);
        assert.equal(detail.events.length, events.length);
      }
      assert.equal((await listCommitments(db, site.id, {}, owner)).length, 5);

      const snapshots = await db.all(
        'SELECT * FROM weekly_commitment_snapshots WHERE site_id = ?', site.id);
      assert.equal(snapshots.length, 1);
      const snapshot = snapshots[0];
      assert.equal(new Date(`${snapshot.week_start}T00:00:00.000Z`).getUTCDay(), 1, 'week starts on Monday');
      assert.equal(Number(snapshot.item_count), 3);
      const items = await db.all(
        'SELECT * FROM weekly_commitment_snapshot_items WHERE snapshot_id = ? ORDER BY promised_day, id',
        snapshot.id);
      assert.equal(items.length, 3);
      for (const item of items) {
        const commitment = await db.get('SELECT * FROM weekly_commitments WHERE id = ?', item.commitment_id);
        assert.equal(item.result, commitment.result);
        assert.equal(item.criterion, commitment.criterion);
        assert.equal(item.promised_day, commitment.promised_day);
        assert.ok(item.promised_day >= snapshot.week_start);
        assert.ok(item.promised_day < addDays(snapshot.week_start, 7));
      }
      const published = await db.get(
        "SELECT * FROM weekly_commitment_events WHERE snapshot_id = ? AND action = 'published'", snapshot.id);
      assert.ok(published);
      assert.equal(published.commitment_id, null);
      assert.equal(published.actor_id, owner.id);

      const ppc = await getWeekPpc(db, site.id, snapshot.week_start, owner);
      assert.equal(ppc.published, true);
      assert.equal(ppc.consolidated, true);
      assert.equal(ppc.provisional, false);
      assert.equal(ppc.status, 'consolidated');
      assert.equal(ppc.denominator, 3);
      assert.equal(ppc.numerator, 1);
      assert.equal(ppc.percentage, 33.3);
      assert.equal(ppc.open_outcomes, 0);
      assert.deepEqual(ppc.cancellations, [{ reason: 'materials', count: 1 }]);
      assert.deepEqual(ppc.added_after_publication, { total: 0, open: 0, kept: 0 });
    }
  }));

test('Northline seeds a published handover dossier whose ZIP export is complete and hash-valid',
  t => withDemoEnvironment(async () => {
    const { db } = await seed(t);
    const storage = new MemoryObjectStorage();
    for (const site of await northlineSites(db)) {
      const owner = await siteOwner(db, site);
      const dossier = await db.get('SELECT * FROM handover_dossiers WHERE site_id = ?', site.id);
      assert.ok(dossier);
      const revision = await db.get('SELECT * FROM handover_dossier_revisions WHERE dossier_id = ?',
        dossier.id);
      assert.equal(revision.status, 'published');
      assert.equal(dossier.current_revision_id, revision.id);
      assert.equal(Number(revision.revision), 1);
      const refs = await db.all(
        'SELECT * FROM handover_revision_refs WHERE revision_id = ? ORDER BY position, id', revision.id);
      assert.deepEqual(refs.map(ref => ref.ref_kind), ['place', 'asset', 'document', 'evidence']);
      assert.equal(revision.content_hash, handoverContentHash(revision, refs));
      for (const ref of refs) {
        assert.ok(ref.label.trim());
        if (ref.ref_kind === 'place') {
          assert.equal(ref.ref_status, 'active');
          assert.ok(JSON.parse(ref.recorded_path).length > 0);
        } else if (ref.ref_kind === 'asset') {
          assert.equal(ref.ref_status, 'installed');
          assert.ok(JSON.parse(ref.recorded_path).length > 0);
        } else {
          assert.equal(ref.ref_status, 'available');
          assert.equal(ref.recorded_path, null);
          const attachment = await db.get(
            'SELECT id FROM attachments WHERE id = ? AND site_id = ?', ref.ref_id, site.id);
          assert.ok(attachment, 'the dossier file reference names a site attachment');
        }
      }

      const referenceIds = refs.filter(ref => ['document', 'evidence'].includes(ref.ref_kind))
        .map(ref => ref.ref_id);
      const persisted = new Map((await db.all(
        `SELECT storage_locator, content_sha256 FROM attachments WHERE site_id = ?
          AND id IN (${referenceIds.map(() => '?').join(', ')})`, site.id, ...referenceIds))
        .map(row => [row.storage_locator, row.content_sha256]));
      await materialiseAttachmentObjects({
        storage, objects: declaredAttachmentObjects(), persistedSha256: persisted,
      });
      const prepared = await prepareHandoverExport(db, {
        siteId: site.id, dossierId: dossier.id, lang: site.jurisdiction === 'IT' ? 'it' : 'en',
      }, owner, storage, { now: new Date(`${plan().referenceDay}T12:00:00.000Z`) });
      const chunks = [];
      for await (const chunk of exportZipChunks(prepared)) chunks.push(chunk);
      const zip = readZipStore(Buffer.concat(chunks));
      const manifest = JSON.parse(zip.entries.find(entry => entry.name === 'manifest.json').data.toString('utf8'));
      const dossierJson = JSON.parse(zip.entries.find(entry => entry.name === 'dossier.json').data.toString('utf8'));
      const pdf = zip.entries.find(entry => entry.name === 'summary.pdf').data;
      assert.equal(manifest.revision_id, revision.id);
      assert.equal(manifest.revision_content_hash, revision.content_hash);
      assert.equal(manifest.hash_valid, true);
      assert.equal(manifest.hash_status, 'verified');
      assert.equal(dossierJson.revision.content_hash, revision.content_hash);
      assert.equal(dossierJson.revision.hash_valid, true);
      assert.equal(dossierJson.refs.length, 4);
      assert.equal(dossierJson.attestations.length, 0);
      assert.equal(dossierJson.release_decisions.length, 0);
      assert.match(pdf.subarray(0, 4).toString('latin1'), /^%PDF/);
      const expectedNames = new Set(['manifest.json', 'dossier.json', 'summary.pdf',
        ...manifest.files.filter(file => file.kind === 'attachment').map(file => file.path)]);
      assert.equal(manifest.files.length, 4);
      assert.deepEqual(new Set(zip.entries.map(entry => entry.name)), expectedNames,
        'the export contains only the manifest, snapshot, PDF and referenced attachments');
      for (const file of manifest.files) {
        const entry = zip.entries.find(item => item.name === file.path);
        assert.ok(entry, file.path);
        assert.equal(entry.sha256, file.sha256);
        assert.equal(entry.size, file.size);
        assert.equal(file.integrity, 'verified');
      }
    }
  }));

test('Northline seed covers the seven exception rules with the reference clock', t => withDemoEnvironment(async () => {
  const { db } = await seed(t);
  const referenceDay = plan().referenceDay;
  const now = `${referenceDay}T12:00:00.000Z`;
  for (const site of await northlineSites(db)) {
    const owner = await siteOwner(db, site);
    const result = await computeExceptions(db, owner, { site_id: site.id }, { now });
    assert.equal(result.sites[0].operationalDate, referenceDay);
    const rule = id => {
      const found = result.rules.find(entry => entry.id === id);
      assert.ok(found, id);
      assert.equal(found.status, 'ok', `${site.code}: ${id}`);
      return found;
    };
    assert.ok(rule('ncr_open_overdue').count >= 1, 'an open NCR is overdue');
    assert.ok(rule('wir_pending_inspection').count >= 1, 'a WIR is waiting for inspection');
    assert.equal(rule('itp_hold_blocking').count, 3, 'unreleased ITP holds block the progress item');
    const punch = rule('punch_blocking_open');
    assert.equal(punch.count, 2);
    assert.ok(punch.items.some(item => item.status === 'open' && item.meta.inPublishedHandover === true
      && item.urgency === 'critical'));
    const commitments = rule('commitments_missed_no_reason');
    assert.ok(commitments.count >= 1);
    const missed = commitments.items.find(item => item.status === 'mancato');
    assert.ok(missed);
    assert.equal(missed.meta.reasonCode, 'to_determine');
    assert.ok(rule('correspondence_unanswered_overdue').count >= 1,
      'an open correspondence past its due date has no answer');

    // Attendance depends on the operational day: on the reference day the seed
    // has work_days for every crew, so the rule is clean. After the seeded
    // calendar ends, with the same source history active, the rule reports the
    // missing day. The threshold/timezone logic itself stays with exceptions.test.
    assert.equal(rule('attendance_missing_operational_day').count, 0);
    const lastDay = (await db.get(
      'SELECT MAX(operational_date) AS last_day FROM work_days WHERE site_id = ?', site.id)).last_day;
    const later = `${addDays(lastDay, 5)}T12:00:00.000Z`;
    const attendance = await computeExceptions(db, owner,
      { site_id: site.id, rule: 'attendance_missing_operational_day' }, { now: later });
    assert.equal(attendance.rules[0].status, 'ok');
    assert.equal(attendance.rules[0].count, 1);
    assert.equal(attendance.rules[0].items[0].ruleId, 'attendance_missing_operational_day');
  }
}));

test('Northline weekly and handover fixtures apply, reapply, reset and reset-apply deterministically',
  t => withDemoEnvironment(async () => {
    const { db, password } = await seed(t);
    const counts = { ...WEEKLY_COUNTS, ...HANDOVER_COUNTS };
    for (const [table, count] of Object.entries(counts)) {
      assert.equal(Number((await db.get(`SELECT COUNT(*) AS count FROM ${table}`)).count), count, table);
    }
    const reapplied = await apply(db, { password: randomBytes(24).toString('base64url') });
    assert.ok(Object.values(reapplied).every(count => count === 0), 'reapply inserts nothing');
    const removed = await reset(db);
    for (const [table, count] of Object.entries(counts)) {
      assert.equal(removed[table], count, `${table} reset count`);
      assert.equal(Number((await db.get(`SELECT COUNT(*) AS count FROM ${table}`)).count), 0,
        `${table} empty after reset`);
    }
    const restored = await resetAndApply(db, { password });
    for (const [table, count] of Object.entries(counts)) {
      assert.equal(restored.inserted[table], count, `${table} reset-apply count`);
    }
  }));

test('reference day 2026-11-20 keeps the fixture snapshot week on a Monday with readable PPC',
  t => withDemoEnvironment(async () => {
    const db = await wbsDatabase(t, 'sqlite');
    await provisionDemoFixture(db);
    const password = randomBytes(24).toString('base64url');
    const seed = await northlineAt('2026-11-20');
    await seed.apply(db, { password });
    t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-11-20T12:00:00.000Z') });
    for (const site of await northlineSites(db)) {
      const owner = await siteOwner(db, site);
      const snapshots = await db.all(
        'SELECT * FROM weekly_commitment_snapshots WHERE site_id = ?', site.id);
      assert.equal(snapshots.length, 1);
      const snapshot = snapshots[0];
      assert.equal(snapshot.week_start, weekStart(snapshot.week_start));
      assert.equal(snapshot.week_start, '2026-11-09',
        `${site.code}: snapshot week is the Monday of the shifted working week`);
      assert.equal(new Date(`${snapshot.week_start}T00:00:00.000Z`).getUTCDay(), 1,
        `${site.code}: snapshot week must start on Monday`);
      const items = await db.all(
        'SELECT * FROM weekly_commitment_snapshot_items WHERE snapshot_id = ? ORDER BY promised_day, id',
        snapshot.id);
      assert.equal(items.length, 3);
      for (const item of items) {
        assert.ok(item.promised_day >= snapshot.week_start, `${site.code}: item before snapshot week`);
        assert.ok(item.promised_day < addDays(snapshot.week_start, 7), `${site.code}: item after snapshot week`);
      }
      const ppc = await getWeekPpc(db, site.id, snapshot.week_start, owner);
      assert.equal(ppc.published, true);
      assert.equal(ppc.consolidated, true);
      assert.equal(ppc.provisional, false);
      assert.equal(ppc.denominator, 3);
      assert.equal(ppc.numerator, 1);
      assert.equal(ppc.percentage, 33.3);
    }
  }));

test('reference day 2026-12-22 keeps commitment events at or before the reference day and the open promise in its week',
  t => withDemoEnvironment(async () => {
    const db = await wbsDatabase(t, 'sqlite');
    await provisionDemoFixture(db);
    const password = randomBytes(24).toString('base64url');
    const referenceDay = '2026-12-22';
    const seed = await northlineAt(referenceDay);
    await seed.apply(db, { password });
    t.mock.timers.enable({ apis: ['Date'], now: new Date(`${referenceDay}T12:00:00.000Z`) });
    const referenceEnd = `${referenceDay}T23:59:59.999Z`;
    const referenceWeekStart = weekStart(referenceDay);
    assert.equal(referenceWeekStart, '2026-12-21');
    for (const site of await northlineSites(db)) {
      const commitments = await db.all(
        'SELECT * FROM weekly_commitments WHERE site_id = ? ORDER BY created_at, id', site.id);
      assert.equal(commitments.length, 5);
      for (const commitment of commitments) {
        assert.ok(commitment.created_at <= referenceEnd, `${site.code}: commitment created after reference day`);
        if (commitment.taken_at) {
          assert.ok(commitment.taken_at <= referenceEnd, `${site.code}: commitment taken after reference day`);
        }
        if (commitment.closed_at) {
          assert.ok(commitment.closed_at <= referenceEnd, `${site.code}: commitment closed after reference day`);
        }
      }
      const events = await db.all(
        'SELECT * FROM weekly_commitment_events WHERE site_id = ?', site.id);
      assert.ok(events.length > 0);
      assert.deepEqual(events.filter(event => event.at > referenceEnd)
        .map(event => `${event.action}@${event.at}`), [],
        `${site.code}: commitment events after the reference day`);
      const open = commitments.find(row => row.status === 'preso');
      assert.ok(open, `${site.code}: a taken commitment is still open`);
      assert.equal(open.promised_day, referenceDay,
        `${site.code}: the open promise lands on the reference day`);
      assert.ok(open.promised_day >= referenceWeekStart,
        `${site.code}: the open promise is before the reference week`);
      assert.ok(open.promised_day < addDays(referenceWeekStart, 7),
        `${site.code}: the open promise is after the reference week`);

      const snapshots = await db.all(
        'SELECT * FROM weekly_commitment_snapshots WHERE site_id = ?', site.id);
      assert.equal(snapshots.length, 1);
      const snapshot = snapshots[0];
      assert.equal(snapshot.week_start, addDays(referenceWeekStart, -7));
      assert.ok(snapshot.published_at <= referenceEnd, `${site.code}: snapshot published after reference day`);
      const items = await db.all(
        'SELECT * FROM weekly_commitment_snapshot_items WHERE snapshot_id = ?', snapshot.id);
      for (const item of items) {
        assert.ok(item.promised_day >= snapshot.week_start,
          `${site.code}: snapshot item before the snapshot week`);
        assert.ok(item.promised_day < addDays(snapshot.week_start, 7),
          `${site.code}: snapshot item after the snapshot week`);
        assert.ok(item.taken_at <= referenceEnd, `${site.code}: snapshot item taken after reference day`);
      }

      const dossier = await db.get('SELECT * FROM handover_dossiers WHERE site_id = ?', site.id);
      assert.ok(dossier.created_at <= referenceEnd, `${site.code}: dossier created after reference day`);
      assert.ok(dossier.updated_at <= referenceEnd, `${site.code}: dossier updated after reference day`);
    }
  }));

test('a user publication survives a later-reference-day rebuild without a fixture snapshot collision',
  t => withDemoEnvironment(async () => {
    const db = await wbsDatabase(t, 'sqlite');
    await provisionDemoFixture(db);
    const password = randomBytes(24).toString('base64url');
    const first = await northlineAt('2026-11-19');
    await first.apply(db, { password });
    const site = (await db.get("SELECT * FROM sites WHERE code = 'NL-IT-01'"));
    const owner = await siteOwner(db, site);
    const monday = '2026-11-16';
    const published = await publishWeek(db, site.id, monday, {}, owner);
    const frozen = await db.all(
      'SELECT * FROM weekly_commitment_snapshot_items WHERE snapshot_id = ? ORDER BY id', published.id);
    assert.ok(frozen.length > 0, 'the user published a non-empty cohort');

    const moved = await northlineAt('2026-11-26');
    const fixtureSnapshot = moved.buildDataset().get('weekly_commitment_snapshots')
      .find(row => row.site_id === site.id);
    assert.equal(fixtureSnapshot.week_start, monday,
      'the later reference day moves the fixture week onto the user publication');
    await moved.resetForRebuild(db);
    await moved.apply(db, { password });

    const sameWeek = await db.all(
      'SELECT * FROM weekly_commitment_snapshots WHERE site_id = ? AND week_start = ?', site.id, monday);
    assert.equal(sameWeek.length, 1, 'the user publication remains the only snapshot of the week');
    assert.equal(sameWeek[0].id, published.id);
    assert.equal(sameWeek[0].published_by_id, owner.id);
    const items = await db.all(
      'SELECT * FROM weekly_commitment_snapshot_items WHERE snapshot_id = ? ORDER BY id', published.id);
    assert.deepEqual(items.map(row => row.id), frozen.map(row => row.id),
      'the frozen user cohort is unchanged');
    assert.equal(await db.get('SELECT 1 AS one FROM weekly_commitment_snapshots WHERE id = ?',
      fixtureSnapshot.id), undefined);
    const fixtureItems = await db.all(
      'SELECT 1 AS one FROM weekly_commitment_snapshot_items WHERE snapshot_id = ?', fixtureSnapshot.id);
    assert.equal(fixtureItems.length, 0);
    const fixtureEvents = await db.all(
      "SELECT 1 AS one FROM weekly_commitment_events WHERE snapshot_id = ? AND action = 'published'",
      fixtureSnapshot.id);
    assert.equal(fixtureEvents.length, 0);
  }));
