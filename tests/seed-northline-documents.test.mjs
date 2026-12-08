// Slice 3 of the Northline demo seed: the document register and the RFI
// correspondence. These tests pin the criteria the card asks for: mixed
// categories, a real site member as issuer of every issued revision, one
// current revision per document, a file on every issued revision, recipients
// drawn from the seeded companies, idempotent apply and a reset to zero.
import { provisionDemoFixture, withDemoEnvironment } from './helpers/demo-seed.mjs';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { test } from 'node:test';
import { snapshotHash } from '../server/correspondence.mjs';
import { apply, reset } from '../server/seed-northline.mjs';
import { listDocuments } from '../server/documents.mjs';
import { createLoginLimiter, login } from '../server/auth.mjs';
import { wbsDatabase } from './helpers/wbs.mjs';

const SEED_TABLES = ['documents', 'document_revisions', 'document_revision_events', 'document_events',
  'correspondence', 'correspondence_recipients', 'correspondence_events',
  'correspondence_transmittal_items', 'correspondence_snapshots'];

const EXPECTED_COUNTS = {
  documents: 20, document_revisions: 30, document_revision_events: 34, document_events: 2,
  correspondence: 14, correspondence_recipients: 18, correspondence_events: 36,
  correspondence_transmittal_items: 4, correspondence_snapshots: 10,
};

// The company names the rest of the seed already uses, per language.
const COMPANIES = {
  IT: ['Montaggi Tramagel — simulazione', 'Impianti Veltoluce — simulazione',
    'Controlli Listarovo — simulazione', 'Forniture Ramofuso — simulazione'],
  UK: ['Flintmere Mechanical — simulation', 'Copperquill Electrical — simulation',
    'Nacrewharf Controls — simulation', 'Coilfen Supplies — simulation'],
};

const sample = (number, label, title) => `${number} ${label}\n${title}\n`;

async function seed(t, { password = randomBytes(24).toString('base64url') } = {}) {
  const db = await wbsDatabase(t, 'sqlite');
  await provisionDemoFixture(db);
  await apply(db, { password });
  return { db, password };
}

async function siteRows(db, table, siteId) {
  return db.all(`SELECT * FROM ${table} WHERE site_id = ?`, siteId);
}

test('Northline seeds ten mixed-category documents per site with coherent revisions', t => withDemoEnvironment(async () => {
  const { db } = await seed(t);
  const sites = await db.all("SELECT * FROM sites WHERE code IN ('NL-IT-01', 'NL-UK-01') ORDER BY code");
  for (const site of sites) {
    const members = await db.all(`SELECT u.id, u.name FROM site_members m JOIN users u ON u.id = m.user_id WHERE m.site_id = ?`, site.id);
    const memberIds = new Set(members.map(member => member.id));
    const memberNames = new Set(members.map(member => member.name));
    const documents = await siteRows(db, 'documents', site.id);
    assert.equal(documents.length, 10);
    assert.deepEqual(new Set(documents.map(row => row.category)),
      new Set(['drawing', 'procedure', 'instruction', 'report', 'other']));

    let supersededThenCurrent = 0;
    for (const document of documents) {
      // The issuer is a real site member, not an invented name.
      assert.ok(memberNames.has(document.issuer), `issuer ${document.issuer} is a site member`);
      assert.ok(memberIds.has(document.created_by), 'creator is a site member');
      const revisions = (await db.all('SELECT * FROM document_revisions WHERE document_id = ? ORDER BY seq', document.id));
      assert.ok(revisions.length >= 1 && revisions.length <= 3, `revision count ${revisions.length} on ${document.number}`);
      assert.deepEqual(revisions.map(row => row.seq), revisions.map((_, index) => index + 1));

      const issuedEvents = await db.all("SELECT * FROM document_revision_events WHERE event = 'issued' AND revision_id IN "
        + `(${revisions.map(() => '?').join(', ')}) ORDER BY at`, ...revisions.map(row => row.id));
      const supersededEvents = await db.all("SELECT * FROM document_revision_events WHERE event = 'superseded' AND revision_id IN "
        + `(${revisions.map(() => '?').join(', ')})`, ...revisions.map(row => row.id));
      for (const event of [...issuedEvents, ...supersededEvents]) {
        assert.ok(memberIds.has(event.actor_id), 'event actor is a site member');
      }

      // One current revision per document: the last issued one, and only that.
      const issuedIds = new Set(issuedEvents.map(event => event.revision_id));
      if (issuedIds.size === 0) {
        assert.equal(document.current_revision_id, null, `${document.number} has no issued revision`);
      } else {
        const current = revisions.find(row => row.id === document.current_revision_id);
        assert.ok(current, `${document.number} has a current revision`);
        assert.ok(issuedIds.has(current.id), 'the current revision was issued');
        const issuedSeqs = revisions.filter(row => issuedIds.has(row.id)).map(row => row.seq);
        assert.equal(current.seq, Math.max(...issuedSeqs), 'the current revision is the last issued one');
      }
      // Every previously issued revision carries exactly one superseded event.
      const supersededIds = new Set(supersededEvents.map(event => event.revision_id));
      assert.equal(supersededIds.size, supersededEvents.length, 'one superseded event per replaced revision');
      for (const row of revisions) {
        const isIssued = issuedIds.has(row.id);
        const isCurrent = document.current_revision_id === row.id;
        assert.equal(isIssued && !isCurrent, supersededIds.has(row.id),
          `${document.number} revision ${row.label} superseded state`);
        // A draft has no events at all; an issued revision has a file.
        const decoration = await db.all('SELECT * FROM document_revision_events WHERE revision_id = ?', row.id);
        const file = await db.get("SELECT * FROM attachments WHERE entity_type = 'document_revision' AND entity_id = ?", row.id);
        const draft = decoration.length === 0;
        if (draft) assert.equal(file, undefined, 'a draft carries no file');
        else {
          assert.ok(file, 'an issued revision carries its file row');
          assert.equal(file.mime, 'text/plain');
          assert.equal(file.filename, `synthetic-${site.code}-${document.number}-${row.label}.txt`);
          const content = sample(document.number, row.label, document.title);
          assert.equal(file.size, Buffer.byteLength(content));
          assert.equal(file.content_sha256, createHash('sha256').update(content).digest('hex'));
        }
        // The events and the draft never move backwards in time.
        for (const event of decoration) assert.ok(event.at > row.created_at, 'events follow the draft');
      }

      // No issued revision survives a withdrawal of the document.
      if (document.status === 'withdrawn') {
        const events = await db.all('SELECT * FROM document_events WHERE document_id = ?', document.id);
        assert.equal(events.length, 1);
        assert.equal(events[0].event, 'withdrawn');
        assert.equal(document.withdrawn_at, events[0].at);
        assert.ok(document.withdrawn_reason);
        assert.ok(memberIds.has(document.withdrawn_by), 'withdrawn by a site member');
        for (const event of issuedEvents) assert.ok(event.at < document.withdrawn_at,
          'no revision issued after the withdrawal');
      } else {
        assert.equal((await db.get('SELECT COUNT(*) AS count FROM document_events WHERE document_id = ?', document.id)).count, 0);
      }

      const hasSuperseded = supersededEvents.length > 0 && issuedIds.has(document.current_revision_id);
      if (hasSuperseded) supersededThenCurrent += 1;
    }
    assert.ok(supersededThenCurrent >= 3, `at least 3 superseded-then-current documents, got ${supersededThenCurrent}`);

    const documentFiles = (await siteRows(db, 'attachments', site.id)).filter(row => row.entity_type === 'document_revision');
    assert.equal(documentFiles.length, 13);
    assert.ok(documentFiles.every(row => row.size > 0 && row.content_sha256?.length === 64));
  }
}));

test('Northline seeds the RFI and correspondence register with the seeded companies', t => withDemoEnvironment(async () => {
  const { db } = await seed(t);
  for (const site of await db.all("SELECT * FROM sites WHERE code IN ('NL-IT-01', 'NL-UK-01') ORDER BY code")) {
    const members = await db.all(`SELECT u.id, u.name FROM site_members m JOIN users u ON u.id = m.user_id WHERE m.site_id = ?`, site.id);
    const memberIds = new Set(members.map(member => member.id));
    const company = COMPANIES[site.jurisdiction];
    const heads = await siteRows(db, 'correspondence', site.id);
    assert.equal(heads.length, 7);
    assert.deepEqual(new Set(heads.map(row => row.kind)),
      new Set(['rfi', 'instruction', 'notice', 'letter', 'transmittal']));
    assert.deepEqual(new Set(heads.map(row => row.status)),
      new Set(['open', 'answered', 'closed', 'cancelled']));
    assert.ok(heads.every(row => company.includes(row.counterparty)), 'counterparties come from the seeded companies');

    for (const head of heads) {
      assert.ok(head.subject && head.body, 'subject and body are set');
      assert.ok(memberIds.has(head.created_by), 'author is a site member');
      const events = await db.all('SELECT * FROM correspondence_events WHERE correspondence_id = ? ORDER BY version', head.id);
      assert.ok(events.length >= 1);
      assert.equal(events[0].event, 'recorded');
      assert.equal(events[0].version, 1);
      assert.deepEqual(events.map(row => row.version), head.kind === 'transmittal' ? [1, 3] : events.map((_, index) => index + 1));
      for (const event of events) assert.ok(memberIds.has(event.actor_id), 'event actor is a site member');

      const recipients = await db.all('SELECT * FROM correspondence_recipients WHERE correspondence_id = ? ORDER BY ordinal', head.id);
      assert.ok(recipients.length >= 1);
      assert.deepEqual(recipients.map(row => row.ordinal), recipients.map((_, index) => index + 1));
      for (const recipient of recipients) {
        assert.ok(company.includes(recipient.name), `recipient ${recipient.name} is a seeded company`);
        if (recipient.email) assert.match(recipient.email, /@northline\.invalid$/);
      }

      const transmissions = events.filter(row => row.event === 'transmitted');
      assert.ok(transmissions.length <= 1, 'at most one transmission');
      const snapshots = await db.all('SELECT * FROM correspondence_snapshots WHERE correspondence_id = ?', head.id);
      assert.equal(snapshots.length, transmissions.length, 'a snapshot per transmission');
      for (const transmission of transmissions) {
        const snapshot = snapshots.find(row => row.event_id === transmission.id);
        assert.ok(snapshot, 'snapshot references its transmission event');
        const content = JSON.parse(snapshot.content);
        assert.equal(content.number, head.number);
        assert.equal(content.subject, head.subject);
        assert.equal(content.body, head.body);
        assert.equal(content.counterparty, head.counterparty);
        assert.equal(content.direction, head.direction);
        assert.equal(snapshot.snapshot_hash, snapshotHash(content, JSON.parse(snapshot.recipients), []));
        assert.deepEqual(JSON.parse(snapshot.recipients).map(row => row.name), recipients.map(row => row.name));
      }

      const items = await db.all('SELECT * FROM correspondence_transmittal_items WHERE correspondence_id = ? ORDER BY ordinal', head.id);
      assert.equal(items.length, head.kind === 'transmittal' ? 2 : 0);
      for (const item of items) {
        const revision = await db.get(`SELECT r.*, d.site_id AS doc_site FROM document_revisions r
          JOIN documents d ON d.id = r.document_id WHERE r.id = ?`, item.document_revision_id);
        assert.equal(revision?.doc_site, site.id);
        assert.equal(revision.label, item.revision_label);
        const issued = await db.get("SELECT 1 FROM document_revision_events WHERE revision_id = ? AND event = 'issued'",
          item.document_revision_id);
        assert.ok(issued, 'transmittals list issued revisions only');
      }

      if (head.document_revision_id) {
        const revision = await db.get(`SELECT r.*, d.site_id AS doc_site FROM document_revisions r
          JOIN documents d ON d.id = r.document_id WHERE r.id = ?`, head.document_revision_id);
        assert.equal(revision.doc_site, site.id);
        assert.ok(await db.get("SELECT 1 FROM document_revision_events WHERE revision_id = ? AND event = 'issued'",
          head.document_revision_id), 'a referenced head revision is issued');
      }

      // Statuses mirror the recorded events, as the module derives them.
      const last = events.at(-1).event;
      assert.equal(head.status,
        last === 'cancelled' ? 'cancelled' : last === 'closed' ? 'closed'
          : events.some(row => row.event === 'answered') ? 'answered' : 'open');
      assert.equal(head.version, events.length + (head.kind === 'transmittal' ? 1 : 0));
    }

    const answered = heads.filter(row => row.status === 'answered');
    assert.equal(answered.length, 2);
    assert.ok(answered.every(row => row.response_required === 1));
    assert.ok(heads.every(row => row.response_required === 0 || row.due_date));
    const rfi = heads.filter(row => row.kind === 'rfi');
    assert.equal(rfi.length, 3);
    assert.ok(rfi.some(row => row.direction === 'incoming') && rfi.some(row => row.direction === 'outgoing'));
  }
}));

test('Northline document and correspondence counts, idempotent reapply and reset to zero', t => withDemoEnvironment(async () => {
  const { db, password } = await seed(t);
  for (const [table, count] of Object.entries(EXPECTED_COUNTS)) {
    assert.equal(Number((await db.get(`SELECT COUNT(*) AS count FROM ${table}`)).count), count, table);
  }
  const counts = await apply(db, { password: randomBytes(24).toString('base64url') });
  assert.ok(Object.values(counts).every(count => count === 0), 'reapply of the installed seed inserts nothing');

  const removed = await reset(db);
  for (const [table, count] of Object.entries(EXPECTED_COUNTS)) {
    assert.equal(removed[table], count, `${table} reset count`);
  }
  for (const table of SEED_TABLES) {
    assert.equal(Number((await db.get(`SELECT COUNT(*) AS count FROM ${table}`)).count), 0, `${table} empty after reset`);
  }
  const revisionFiles = await db.get("SELECT COUNT(*) AS count FROM attachments WHERE entity_type = 'document_revision'");
  assert.equal(Number(revisionFiles.count), 0, 'revision file rows are removed');
  // The ledger no longer owns the register rows.
  const ledger = await db.all(`SELECT 1 FROM demo_seed_records WHERE table_name IN (${SEED_TABLES.map(() => '?').join(', ')})`, ...SEED_TABLES);
  assert.equal(ledger.length, 0);

  const again = await reset(db);
  assert.ok(Object.values(again).every(count => count === 0), 'a reset after a reset removes nothing');

  const restored = await apply(db, { password });
  for (const [table, count] of Object.entries(EXPECTED_COUNTS)) {
    assert.equal(restored[table], count, `${table} reapply count`);
  }
}));

test('Northline seeded documents are readable through the document register routes', t => withDemoEnvironment(async () => {
  const { db, password } = await seed(t);
  await login(db, { email: 'owner.it@northline.invalid', password }, { limiter: createLoginLimiter() });
  const user = await db.get('SELECT * FROM users WHERE email = ?', 'owner.it@northline.invalid');
  const site = await db.get("SELECT * FROM sites WHERE code = 'NL-IT-01'");
  const documents = await listDocuments(db, site.id, user);
  assert.equal(documents.length, 10);
  const withCurrent = documents.filter(row => row.currentRevision);
  assert.equal(withCurrent.length, 9);
  for (const document of withCurrent) {
    assert.equal(typeof document.currentRevision.state, 'string');
    assert.equal(document.currentRevision.file?.filename.endsWith('.txt'), true);
  }
  const withdrawn = documents.find(row => row.status === 'withdrawn');
  assert.equal(withdrawn.currentRevision.state, 'issued');
  const drafts = documents.filter(row => row.revisions.some(revision => revision.state === 'draft'));
  assert.equal(drafts.length, 2);
}));

// Codex found this on review of slice 3: reapplying the seed used to rewrite
// documents.current_revision_id from the fixture plan, so a revision a user had
// issued in the meantime was silently replaced by an older one. The pointer is
// now initialised only while it is still null.
test('reapplying the seed preserves a revision issued after the first apply', t => withDemoEnvironment(async () => {
  const { db } = await seed(t);
  const site = await db.get("SELECT id FROM sites WHERE code = 'NL-IT-01'");
  const document = await db.get('SELECT * FROM documents WHERE site_id = ? AND current_revision_id IS NOT NULL ORDER BY number LIMIT 1', site.id);
  assert.ok(document, 'a seeded document has a current revision to start from');
  const latest = await db.get('SELECT * FROM document_revisions WHERE document_id = ? ORDER BY seq DESC LIMIT 1', document.id);
  assert.ok(latest, 'the document has revisions');

  // Stand in for issueRevision(): a newer revision becomes the current pointer.
  const issuedAt = new Date().toISOString();
  const userRevisionId = `test-user-issued-${document.id}`;
  const nextSeq = Number(latest.seq) + 1;
  const row = { ...latest, id: userRevisionId, seq: nextSeq, label: `P.${String(nextSeq).padStart(2, '0')}` };
  const columns = Object.keys(row);
  await db.run(`INSERT INTO document_revisions (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`,
    ...columns.map(column => row[column]));
  await db.run('UPDATE documents SET current_revision_id = ?, updated_at = ? WHERE id = ?', userRevisionId, issuedAt, document.id);

  await apply(db, { password: randomBytes(24).toString('base64url') });

  const after = await db.get('SELECT current_revision_id FROM documents WHERE id = ?', document.id);
  assert.equal(after.current_revision_id, userRevisionId, 'reapply keeps the revision the user issued');
  const kept = await db.get('SELECT 1 AS present FROM document_revisions WHERE id = ?', userRevisionId);
  assert.ok(kept, 'the user revision row is still there');
}));
