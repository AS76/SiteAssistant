// Slice 4 of the Northline demo seed: the NCR and WIR quality registers.
// These tests pin the criteria the card asks for: six NCRs per site across
// different cycles, six WIRs per site with every outcome, places drawn from
// the seeded hierarchy, a requester who never inspects their own request, a
// verification that carries a note and an allowlisted evidence file, a failed
// inspection that raises its NCR, idempotent apply and a reset to zero.
import { provisionDemoFixture, withDemoEnvironment } from './helpers/demo-seed.mjs';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { test } from 'node:test';
import { apply, plan, reset } from '../server/seed-northline.mjs';
import { getNcr, listNcrs } from '../server/quality.mjs';
import { getWir, listWirs } from '../server/wir.mjs';
import { createLoginLimiter, login } from '../server/auth.mjs';
import { moduleAllowed } from '../server/module-access.mjs';
import { wbsDatabase } from './helpers/wbs.mjs';

const SEED_TABLES = ['quality_ncr_counters', 'quality_ncrs', 'quality_ncr_responses', 'quality_ncr_events',
  'quality_wir_counters', 'quality_wirs', 'quality_wir_events'];

const EXPECTED_COUNTS = { quality_ncr_counters: 2, quality_ncrs: 12, quality_ncr_responses: 8, quality_ncr_events: 30,
  quality_wir_counters: 2, quality_wirs: 12, quality_wir_events: 24 };

// The attachment allowlist the register modules enforce.
const MAX_FILE_BYTES = 10 * 1024 * 1024;

// The sample text the seed hashes into the two quality attachment rows.
const EVIDENCE_TEXT = ['Verbale di ispezione a campione dei morsetti del quadro Q01.',
  'Sample inspection record of the Q01 panel terminals.'];
const REQUEST_TEXT = ['Riepilogo delle terminazioni completate sul quadro Q01.',
  'Summary of the terminations completed on the Q01 panel.'];

async function seed(t, { password = randomBytes(24).toString('base64url') } = {}) {
  const db = await wbsDatabase(t, 'sqlite');
  await provisionDemoFixture(db);
  await apply(db, { password });
  return { db, password };
}

async function siteRows(db, table, siteId) {
  return db.all(`SELECT * FROM ${table} WHERE site_id = ?${table.startsWith('quality') ? ' ORDER BY number' : ''}`, siteId);
}

test('Northline seeds six NCRs per site with draft, issued, answered, accepted, verified and cancelled cycles',
  t => withDemoEnvironment(async () => {
    const { db } = await seed(t);
    const referenceEnd = `${plan().referenceDay}T23:59:59.999Z`;
    const sites = await db.all("SELECT * FROM sites WHERE code IN ('NL-IT-01', 'NL-UK-01') ORDER BY code");
    for (const site of sites) {
      const language = { IT: 0, UK: 1 }[site.jurisdiction];
      const members = new Set((await db.all('SELECT user_id FROM site_members WHERE site_id = ?', site.id))
        .map(row => row.user_id));
      const ncrs = await siteRows(db, 'quality_ncrs', site.id);
      assert.equal(ncrs.length, 6);
      assert.deepEqual(ncrs.map(row => row.number), [1, 2, 3, 4, 5, 6]);
      assert.deepEqual(ncrs.map(row => row.display_number),
        ['NCR-0001', 'NCR-0002', 'NCR-0003', 'NCR-0004', 'NCR-0005', 'NCR-0006']);
      assert.ok(ncrs.every((row, index, list) => index === 0 || row.created_at > list[index - 1].created_at),
        'numbers follow the creation order');
      assert.deepEqual(new Set(ncrs.map(row => row.status)),
        new Set(['draft', 'issued', 'response_recorded', 'response_accepted', 'closed', 'cancelled']));

      const counter = await db.get('SELECT * FROM quality_ncr_counters WHERE site_id = ?', site.id);
      assert.equal(counter.last_number, 6, 'the counter owns the highest allocated number');

      for (const ncr of ncrs) {
        assert.ok(ncr.title.trim() && ncr.description.trim(), 'title and description are set');
        assert.ok(ncr.responsible_company_name && ncr.responsible_company_name.trim(), 'responsible company is set');
        assert.ok(members.has(ncr.created_by), 'creator is a site member');
        if (ncr.place_id) {
          const place = await db.get('SELECT id FROM places WHERE site_id = ? AND id = ? AND archived_at IS NULL',
            site.id, ncr.place_id);
          assert.ok(place, 'the named place belongs to the seeded hierarchy');
        }
        if (ncr.external_reference) assert.ok(ncr.external_reference.trim());

        const events = await db.all('SELECT * FROM quality_ncr_events WHERE ncr_id = ? ORDER BY at, id', ncr.id);
        const responses = await db.all('SELECT * FROM quality_ncr_responses WHERE ncr_id = ? ORDER BY seq', ncr.id);
        for (const event of events) {
          assert.ok(members.has(event.actor_id), 'event actor is a site member');
          assert.ok(event.at <= referenceEnd && event.at >= ncr.created_at, 'events stay within the seeded story');
        }
        assert.deepEqual(events.map(row => row.version), events.map((_, index) => index + 2));
        assert.equal(ncr.version, events.length + 1, 'one version per recorded act');

        if (ncr.document_revision_id) {
          const revision = await db.get(`SELECT r.*, d.site_id AS document_site,
              (SELECT MIN(e.at) FROM document_revision_events e WHERE e.revision_id = r.id AND e.event = 'issued') AS issued_at
            FROM document_revisions r JOIN documents d ON d.id = r.document_id WHERE r.id = ?`, ncr.document_revision_id);
          assert.equal(revision.document_site, site.id, 'the revision belongs to the same site');
          assert.ok(revision.issued_at, 'the named revision was issued');
          assert.ok(revision.issued_at <= ncr.created_at, 'the revision was issued before the NCR recorded it');
        }

        if (ncr.status === 'draft') {
          assert.equal(events.length, 0, 'a draft has no recorded act');
          assert.equal(ncr.updated_at, ncr.created_at);
          assert.equal(ncr.current_response_id, null);
        } else {
          assert.equal(events.at(-1).event, ncr.status === 'cancelled' ? 'cancelled'
            : ncr.status === 'issued' ? 'issued'
              : ncr.status === 'response_recorded' ? 'response_recorded'
                : ncr.status === 'response_accepted' ? 'response_accepted'
                  : 'closed');
          assert.equal(ncr.updated_at, events.at(-1).at);
        }

        if (ncr.status === 'cancelled') {
          assert.ok(events.at(-1).note, 'a cancellation keeps its reason');
          assert.equal(ncr.accepted_response_id, null);
        }

        if (['response_recorded', 'response_accepted', 'closed'].includes(ncr.status)) {
          assert.equal(responses.length, ncr.status === 'closed' ? 2 : 1);
          assert.deepEqual(responses.map(row => row.seq), responses.map((_, index) => index + 1));
          // The current pointer follows the module: it stays on the response
          // under review while it is recorded or accepted, never on a refusal.
          const current = responses.find(row => row.id === ncr.current_response_id);
          assert.ok(current, 'the current response pointer resolves');
          assert.equal(current.seq, responses.length,
            'the current pointer names the last recorded response');
          for (const response of responses) {
            assert.ok(members.has(response.response_by_id), 'response author is a site member');
            assert.ok(response.note.trim(), 'a response carries its note');
            assert.ok(response.response_at > ncr.created_at && response.response_at <= referenceEnd);
            assert.ok(response.response_at >= events.find(event => event.event === 'response_recorded'
              && event.response_id === response.id).at);
          }
        }

        if (['response_accepted', 'closed'].includes(ncr.status)) {
          const accepted = responses.find(row => row.id === ncr.accepted_response_id);
          assert.ok(accepted, 'the accepted response exists');
          assert.equal(ncr.current_response_id, ncr.accepted_response_id,
            'an accepted head points both pointers at the accepted response');
          assert.notEqual(ncr.accepted_by_id, accepted.response_by_id,
            'the response author does not accept their own response');
          assert.equal(ncr.accepted_at <= events.find(event => event.event === 'response_accepted').at, true);
        }

        if (ncr.status === 'closed') {
          // The first response was refused and stays in history, like the module keeps it.
          const rejected = events.find(event => event.event === 'response_rejected');
          assert.equal(rejected.response_id, responses[0].id, 'the refusal names the first response');
          assert.ok(rejected.note, 'a rejection keeps its reason');
          const accepted = responses.find(row => row.id === ncr.accepted_response_id);
          assert.equal(responses.indexOf(accepted), 1, 'the second response is the accepted one');
          assert.notEqual(ncr.resolution_verified_by_id, accepted.response_by_id,
            'the response author does not verify their own resolution');
          assert.ok(ncr.resolution_evidence_note, 'the verification carries a note');
          const evidence = await db.all(`SELECT * FROM attachments
            WHERE entity_type = 'quality_ncr' AND entity_id = ?`, ncr.id);
          assert.equal(evidence.length, 1, 'the verification carries an evidence file');
          const file = evidence[0];
          const filename = `synthetic-${site.code}-${ncr.display_number}-evidence.txt`;
          const sample = `${filename}\n${EVIDENCE_TEXT[language]}\n`;
          assert.equal(file.mime, 'text/plain');
          assert.equal(file.filename, filename);
          assert.equal(file.size, Buffer.byteLength(sample));
          assert.ok(file.size > 0 && file.size < MAX_FILE_BYTES, 'the file stays inside the allowlist');
          assert.equal(file.content_sha256, createHash('sha256').update(sample).digest('hex'));
          assert.ok(file.created_at < ncr.resolution_verified_at && file.created_at > ncr.accepted_at,
            'the evidence was attached before the verification and after the acceptance');
          assert.ok(members.has(file.uploaded_by), 'the evidence was uploaded by a site member');
          assert.ok(ncr.closed_at && members.has(ncr.closed_by_id), 'a closed head records who closed it');
        }
      }

      // The failed WIR of this site names an NCR the inspection raised.
      const failed = await db.get(`SELECT * FROM quality_wirs WHERE site_id = ? AND status = 'failed'`, site.id);
      assert.ok(failed, 'this site has one failed inspection');
      const raised = await db.get('SELECT * FROM quality_ncrs WHERE id = ?', failed.quality_ncr_id);
      assert.ok(raised && raised.status !== 'cancelled', 'the linked NCR exists and is live');
      assert.equal(raised.site_id, site.id);
      assert.equal(raised.created_by, failed.inspector_id, 'the failed inspection raised the linked NCR');
      assert.ok(raised.created_at >= failed.inspected_at, 'the NCR follows the failed inspection');
    }
  }));

test('Northline seeds six WIRs per site with mixed inspections, a failed link and a re-inspection',
  t => withDemoEnvironment(async () => {
    const { db } = await seed(t);
    const referenceEnd = `${plan().referenceDay}T23:59:59.999Z`;
    const sites = await db.all("SELECT * FROM sites WHERE code IN ('NL-IT-01', 'NL-UK-01') ORDER BY code");
    for (const site of sites) {
      const language = { IT: 0, UK: 1 }[site.jurisdiction];
      const members = new Set((await db.all('SELECT user_id FROM site_members WHERE site_id = ?', site.id))
        .map(row => row.user_id));
      const wirs = await siteRows(db, 'quality_wirs', site.id);
      assert.equal(wirs.length, 6);
      assert.deepEqual(wirs.map(row => row.number), [1, 2, 3, 4, 5, 6]);
      assert.deepEqual(wirs.map(row => row.display_number),
        ['WIR-0001', 'WIR-0002', 'WIR-0003', 'WIR-0004', 'WIR-0005', 'WIR-0006']);
      assert.ok(wirs.every((row, index, list) => index === 0 || row.created_at > list[index - 1].created_at),
        'numbers follow the request order');
      assert.deepEqual(new Set(wirs.map(row => row.status)),
        new Set(['requested', 'passed', 'failed', 'closed', 'cancelled']));

      const counter = await db.get('SELECT * FROM quality_wir_counters WHERE site_id = ?', site.id);
      assert.equal(counter.last_number, 6, 'the counter owns the highest allocated number');

      let checkedSuperseded = false;
      for (const wir of wirs) {
        assert.ok(wir.title.trim() && wir.description.trim());
        assert.ok(wir.itp_point_code.trim(), 'the inspection test plan point is recorded');
        const place = await db.get('SELECT id FROM places WHERE site_id = ? AND id = ? AND archived_at IS NULL',
          site.id, wir.place_id);
        assert.ok(place, 'every WIR names a place of the seeded hierarchy');
        assert.ok(members.has(wir.requested_by_id), 'the requester is a site member');
        if (wir.asset_id) {
          const asset = await db.get('SELECT id FROM assets WHERE site_id = ? AND id = ? AND archived_at IS NULL',
            site.id, wir.asset_id);
          assert.ok(asset, 'the named asset belongs to the site');
        }
        if (wir.document_revision_id) {
          const revision = await db.get(`SELECT r.*, d.site_id AS document_site,
              (SELECT MIN(e.at) FROM document_revision_events e WHERE e.revision_id = r.id AND e.event = 'issued') AS issued_at
            FROM document_revisions r JOIN documents d ON d.id = r.document_id WHERE r.id = ?`, wir.document_revision_id);
          assert.equal(revision.document_site, site.id);
          assert.ok(revision.issued_at && revision.issued_at <= wir.requested_at,
            'the named revision was issued before the request');
        }

        const events = await db.all('SELECT * FROM quality_wir_events WHERE wir_id = ? ORDER BY at, id', wir.id);
        assert.equal(events[0].event, 'requested');
        assert.equal(events[0].actor_id, wir.requested_by_id);
        assert.equal(events[0].at, wir.requested_at);
        assert.deepEqual(events.map(row => row.version), events.map((_, index) => index + 1));
        assert.equal(wir.version, events.length, 'one version per recorded act');
        for (const event of events) {
          assert.ok(members.has(event.actor_id), 'event actor is a site member');
          assert.ok(event.at <= referenceEnd, 'events stay within the seeded story');
        }

        if (wir.status === 'requested') {
          assert.equal(events.length, 1);
          assert.equal(wir.inspector_id, null);
          assert.equal(wir.inspected_at, null);
          const files = await db.all(`SELECT * FROM attachments WHERE entity_type = 'quality_wir' AND entity_id = ?`, wir.id);
          assert.equal(files.length, 1, 'the open request carries its evidence summary');
          const file = files[0];
          const filename = `synthetic-${site.code}-${wir.display_number}-request.txt`;
          const sample = `${filename}\n${REQUEST_TEXT[language]}\n`;
          assert.equal(file.mime, 'text/plain');
          assert.equal(file.filename, filename);
          assert.equal(file.size, Buffer.byteLength(sample));
          assert.ok(file.size > 0 && file.size < MAX_FILE_BYTES);
          assert.equal(file.content_sha256, createHash('sha256').update(sample).digest('hex'));
          assert.ok(file.created_at > wir.requested_at, 'the summary follows the request');
        }

        if (['passed', 'failed', 'closed'].includes(wir.status)) {
          assert.notEqual(wir.inspector_id, wir.requested_by_id, 'the requester does not inspect their own request');
          assert.ok(members.has(wir.inspector_id), 'the inspector is a site member');
          assert.ok(wir.inspected_at > wir.requested_at);
          assert.ok(wir.outcome_note.trim(), 'the inspection records its outcome note');
          assert.equal(events[1].event, 'inspected');
          assert.equal(events[1].actor_id, wir.inspector_id);
          assert.equal(events[1].at, wir.inspected_at);
          assert.equal(events[1].note, wir.outcome_note);
        }

        if (wir.status === 'failed') {
          assert.ok(wir.outcome_note.length >= 3, 'a failure carries its reason');
          assert.ok(wir.quality_ncr_id, 'a failed inspection raises its NCR');
        } else {
          assert.equal(wir.quality_ncr_id, null, 'only a failed inspection links an NCR');
        }

        if (wir.status === 'passed') {
          assert.equal(events.length, 2);
          assert.equal(events.at(-1).at, wir.updated_at);
        }

        if (wir.status === 'closed') {
          assert.equal(events.length, 3);
          assert.equal(events.at(-1).event, 'closed');
          assert.equal(events.at(-1).actor_id, wir.requested_by_id, 'the requester side closes the record');
        }

        if (wir.status === 'cancelled') {
          assert.equal(wir.inspector_id, null, 'a cancelled request is never inspected');
          assert.equal(events.length, 2);
          assert.equal(events.at(-1).event, 'cancelled');
          assert.ok(events.at(-1).note, 'a cancellation keeps its reason');
        }

        if (wir.supersedes_wir_id) {
          const superseded = await db.get('SELECT * FROM quality_wirs WHERE id = ?', wir.supersedes_wir_id);
          assert.ok(superseded && superseded.site_id === site.id);
          assert.equal(superseded.status, 'failed', 'a re-inspection supersedes the failed request');
          assert.ok(wir.requested_at > superseded.inspected_at, 'the re-inspection follows the failure');
          checkedSuperseded = true;
        }
      }
      assert.ok(checkedSuperseded, 'this site records a re-inspection');
    }
  }));

test('Northline quality counts, idempotent reapply and reset to zero', t => withDemoEnvironment(async () => {
  const { db, password } = await seed(t);
  for (const [table, count] of Object.entries(EXPECTED_COUNTS)) {
    assert.equal(Number((await db.get(`SELECT COUNT(*) AS count FROM ${table}`)).count), count, table);
  }
  const passing = await apply(db, { password: randomBytes(24).toString('base64url') });
  assert.ok(Object.values(passing).every(count => count === 0), 'reapply of the installed seed inserts nothing');

  const removed = await reset(db);
  for (const [table, count] of Object.entries(EXPECTED_COUNTS)) {
    assert.equal(removed[table], count, `${table} reset count`);
  }
  for (const table of SEED_TABLES) {
    assert.equal(Number((await db.get(`SELECT COUNT(*) AS count FROM ${table}`)).count), 0, `${table} empty after reset`);
  }
  const qualityFiles = await db.get(`SELECT COUNT(*) AS count FROM attachments
    WHERE entity_type IN ('quality_ncr', 'quality_ncr_response', 'quality_ncr_event', 'quality_wir')`);
  assert.equal(Number(qualityFiles.count), 0, 'quality attachment rows are removed');
  // The ledger no longer owns the quality rows.
  const ledger = await db.all(`SELECT 1 FROM demo_seed_records WHERE table_name IN (${SEED_TABLES.map(() => '?').join(', ')})`,
    ...SEED_TABLES);
  assert.equal(ledger.length, 0);

  const again = await reset(db);
  assert.ok(Object.values(again).every(count => count === 0), 'a reset after a reset removes nothing');

  const restored = await apply(db, { password });
  for (const [table, count] of Object.entries(EXPECTED_COUNTS)) {
    assert.equal(restored[table], count, `${table} reapply count`);
  }
}));

test('Northline seeded quality registers are readable through the register routes', t => withDemoEnvironment(async () => {
  const { db, password } = await seed(t);
  await login(db, { email: 'owner.it@northline.invalid', password }, { limiter: createLoginLimiter() });
  const user = await db.get('SELECT * FROM users WHERE email = ?', 'owner.it@northline.invalid');
  const site = await db.get("SELECT * FROM sites WHERE code = 'NL-IT-01'");

  const ncrs = await listNcrs(db, site.id, user);
  assert.equal(ncrs.length, 6);
  assert.equal((await listNcrs(db, site.id, user, { status: 'closed' })).length, 1);
  const closed = ncrs.find(row => row.status === 'closed');
  const read = await getNcr(db, closed.id, user);
  assert.equal(read.displayNumber, closed.displayNumber);
  assert.equal(read.responses.length, 2);
  assert.deepEqual(read.responses.map(row => row.seq), [1, 2]);
  assert.equal(read.events.length, 7);
  assert.ok(read.events.some(row => row.event === 'response_rejected'));
  assert.equal(read.attachments.length, 1);
  assert.equal(read.attachments[0].filename, `synthetic-NL-IT-01-${closed.displayNumber}-evidence.txt`);
  assert.ok(read.resolutionEvidenceNote);

  const wirs = await listWirs(db, site.id, user);
  assert.equal(wirs.length, 6);
  const failed = wirs.find(row => row.status === 'failed');
  const failedRead = await getWir(db, failed.id, user);
  assert.equal(failedRead.status, 'failed');
  assert.notEqual(failedRead.inspectorId, failedRead.requestedById);
  assert.ok(failedRead.qualityNcrId, 'the failed inspection names its NCR');
  const reinspection = wirs.find(row => row.displayNumber === 'WIR-0006');
  const reinspectionRead = await getWir(db, reinspection.id, user);
  assert.equal(reinspectionRead.supersedesWirId, failed.id);
  assert.equal(reinspectionRead.status, 'passed');
  assert.equal(reinspectionRead.itpPointCode, failedRead.itpPointCode);
}));

// Codex found this on review of slice 4: quality.mjs clears both response
// pointers when a user rejects a response, so a null pointer on an existing NCR
// head is a real state. The seed used to treat it as uninitialised and put the
// rejected fixture response back. The pointers are now linked only on heads the
// apply inserted.
test('reapplying the seed leaves an NCR whose response the user rejected untouched', t => withDemoEnvironment(async () => {
  const { db } = await seed(t);
  const site = await db.get("SELECT id FROM sites WHERE code = 'NL-IT-01'");
  const head = await db.get(`SELECT * FROM quality_ncrs WHERE site_id = ?
    AND current_response_id IS NOT NULL ORDER BY number LIMIT 1`, site.id);
  assert.ok(head, 'a seeded NCR has a current response to start from');

  // recordNcrEvent('response_rejected') does exactly this: the head returns to
  // issued with no current response and no accepted response.
  const rejectedAt = new Date().toISOString();
  await db.run(`UPDATE quality_ncrs SET status = 'issued', version = version + 1,
    current_response_id = NULL, accepted_response_id = NULL, updated_at = ? WHERE id = ?`, rejectedAt, head.id);

  await apply(db, { password: randomBytes(24).toString('base64url') });

  const after = await db.get('SELECT status, current_response_id, accepted_response_id FROM quality_ncrs WHERE id = ?', head.id);
  assert.equal(after.current_response_id, null, 'the rejected response is not restored as current');
  assert.equal(after.accepted_response_id, null, 'no response is marked accepted');
}));

// Codex found this on review of slice 4: documents and quality are strict
// modules excluded from the default preset, and the seeded sites selected no
// preset, so the editors the fixtures attribute work to could not open either
// register. The demo sites now declare the full preset.
test('every seeded member can open the registers the fixtures populate', t => withDemoEnvironment(async () => {
  const { db } = await seed(t);
  const sites = await db.all("SELECT * FROM sites WHERE code IN ('NL-IT-01', 'NL-UK-01') ORDER BY code");
  for (const site of sites) {
    const members = await db.all(`SELECT u.id, u.email FROM site_members m
      JOIN users u ON u.id = m.user_id WHERE m.site_id = ?`, site.id);
    assert.ok(members.length > 0, `${site.code} has members`);
    for (const member of members) {
      for (const module of ['documents', 'quality']) {
        assert.equal(await moduleAllowed(db, site.id, { id: member.id }, module), true,
          `${member.email} can open ${module} on ${site.code}`);
      }
    }
  }
}));

// The first adoption fills NULL with the full preset its fixtures need. Once
// the shell belongs to the ledger, both a chosen preset and a later NULL are
// operational edits: compatible reapply must leave them exactly as they are.
test('compatible reapply preserves every module preset edit on an existing shell', t => withDemoEnvironment(async () => {
  const { db } = await seed(t);
  const site = await db.get("SELECT id FROM sites WHERE code = 'NL-IT-01'");
  assert.equal((await db.get('SELECT module_preset FROM sites WHERE id = ?', site.id)).module_preset, 'full');

  await db.run('UPDATE sites SET module_preset = NULL WHERE id = ?', site.id);
  await apply(db, { password: 'preset-test-password' });
  assert.equal((await db.get('SELECT module_preset FROM sites WHERE id = ?', site.id)).module_preset, null,
    'a user-cleared preset is not restored by reapply');

  await db.run("UPDATE sites SET module_preset = 'minimal' WHERE id = ?", site.id);
  await apply(db, { password: 'preset-test-password' });
  assert.equal((await db.get('SELECT module_preset FROM sites WHERE id = ?', site.id)).module_preset, 'minimal',
    'an explicit preset survives reapply');
}));
