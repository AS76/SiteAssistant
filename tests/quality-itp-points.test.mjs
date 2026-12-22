import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

import { openSqliteTestDb, openTestDb, isPg } from './helpers/db.mjs';
import { authFixture, requestListener } from './helpers/auth.mjs';
import { createSite } from '../server/repository.mjs';
import { createItpPoint } from '../server/itp.mjs';
import { createServer } from '../server/http.mjs';

const pgSkip = isPg ? false : 'PostgreSQL not available locally';
const at = '2026-02-01T08:00:00.000Z';

for (const driver of ['sqlite', 'pg']) test(`quality ITP points ${driver}`,
  { skip: driver === 'pg' ? pgSkip : false }, async t => {
    const database = await (driver === 'sqlite' ? openSqliteTestDb() : openTestDb());
    const db = database.db;
    t.after(database.close);
    const auth = await authFixture(db);
    const api = requestListener(createServer(db));
    const call = (method, path, { body, as = 'owner', cookie } = {}) =>
      api(path, { method, body, cookie: cookie ?? auth.cookies[as] });
    let sourceRow = 0;

    const grant = (site, userId, module = 'quality') => db.run(`INSERT INTO member_module_access
      (id, site_id, user_id, module, allowed, created_at, updated_at)
      VALUES (?, ?, ?, ?, TRUE, ?, ?)`, randomUUID(), site.id, userId, module, at, at);
    const newSite = async label => {
      const site = await createSite(db, { code: randomUUID(), name: `Synthetic ITP ${label}` });
      for (const role of ['owner', 'editor', 'verifier', 'viewer']) {
        await db.run('INSERT INTO site_members (site_id, user_id, role) VALUES (?, ?, ?)',
          site.id, auth.users[role].id, role);
      }
      for (const role of ['editor', 'verifier', 'viewer']) await grant(site, auth.users[role].id);
      return site;
    };
    const item = async site => {
      const id = randomUUID();
      await db.run(`INSERT INTO site_progress_items (id, site_id, description, source_row, created_at)
        VALUES (?, ?, 'Synthetic ITP activity', ?, ?)`, id, site.id, ++sourceRow, at);
      return id;
    };
    const place = async site => {
      const id = randomUUID();
      await db.run(`INSERT INTO places (id, site_id, kind, name, created_at, updated_at, created_by)
        VALUES (?, ?, 'zone', 'Synthetic ITP zone', ?, ?, ?)`, id, site.id, at, at, auth.users.owner.id);
      return id;
    };
    const revision = async site => {
      const documentId = randomUUID(), revisionId = randomUUID();
      await db.run(`INSERT INTO documents
        (id, site_id, number, display_number, title, category, issuer, created_at, created_by, updated_at)
        VALUES (?, ?, ?, ?, 'Synthetic ITP document', 'report', 'Synthetic issuer', ?, ?, ?)`,
      documentId, site.id, `ITP-${randomUUID()}`, 'ITP-DOC', at, auth.users.owner.id, at);
      await db.run(`INSERT INTO document_revisions
        (id, document_id, site_id, seq, title, created_at, created_by)
        VALUES (?, ?, ?, 1, 'Synthetic ITP revision', ?, ?)`,
      revisionId, documentId, site.id, at, auth.users.owner.id);
      await db.run(`INSERT INTO document_revision_events
        (id, revision_id, site_id, event, actor_id, at, note)
        VALUES (?, ?, ?, 'issued', ?, ?, NULL)`,
      randomUUID(), revisionId, site.id, auth.users.owner.id, at);
      return revisionId;
    };
    const baseInput = (site, overrides = {}) => ({
      site_id: site.id,
      code: `H-${randomUUID().slice(0, 8)}`,
      type: 'hold',
      title: 'Synthetic hold inspection',
      acceptance_criteria: 'Synthetic measurable acceptance criterion',
      ...overrides,
    });
    const create = (site, overrides = {}, as = 'editor') =>
      call('POST', '/api/quality/itp-points', { as, body: baseInput(site, overrides) });
    const hold = async (site, itemId, overrides = {}) => {
      const answer = await create(site, { site_progress_item_id: itemId, ...overrides });
      assert.equal(answer.status, 201);
      return answer.body;
    };
    const witness = async (site, overrides = {}) => {
      const answer = await create(site, { type: 'witness', ...overrides });
      assert.equal(answer.status, 201);
      return answer.body;
    };
    const event = (point, name, overrides = {}, as = 'owner') => call('POST',
      `/api/quality/itp-points/${point.id}/events`, {
        as, body: { event: name, version: point.version, ...overrides },
      });
    const ready = async (point, as = 'editor') => {
      const answer = await event(point, 'ready', {}, as);
      assert.equal(answer.status, 200);
      return answer.body;
    };
    const declare = (itemId, body = { percent: 20 }, as = 'editor') =>
      call('POST', `/api/site-progress/${itemId}/declarations`, { as, body });
    const passedWir = async (site, point) => {
      const placeId = point.placeId ?? await place(site);
      const created = await call('POST', '/api/quality/wirs', {
        as: 'editor',
        body: {
          site_id: site.id, title: 'Synthetic ITP evidence WIR',
          description: 'Synthetic WIR linked to the ITP point', place_id: placeId,
          itp_point_id: point.id,
          ...(point.documentRevisionId ? { document_revision_id: point.documentRevisionId } : {}),
        },
      });
      assert.equal(created.status, 201);
      const inspected = await call('POST', `/api/quality/wirs/${created.body.id}/events`, {
        as: 'owner',
        body: {
          event: 'inspected', outcome: 'passed', note: 'Synthetic ITP evidence inspection',
          version: created.body.version,
        },
      });
      assert.equal(inspected.status, 200);
      assert.equal(inspected.body.status, 'passed');
      return inspected.body;
    };
    const detail = (id, as = 'viewer') => call('GET', `/api/quality/itp-points/${id}`, { as });
    const auditRows = site => db.all(`SELECT * FROM audit_events
      WHERE site_id = ? AND entity_type = 'itp_point' ORDER BY at, id`, site.id);
    const declarationCount = async itemId => Number((await db.get(
      'SELECT count(*) AS total FROM progress_declarations WHERE site_progress_item_id = ?', itemId)).total);

    await t.test('an unreleased hold blocks first declarations and redeclarations; a witness never blocks', async () => {
      const site = await newSite('gate');
      const blockedItem = await item(site);
      const point = await hold(site, blockedItem);
      const first = await declare(blockedItem);
      assert.equal(first.status, 409);
      assert.equal(first.body.code, 'ITP_HOLD_POINT_BLOCKING');
      assert.equal(await declarationCount(blockedItem), 0);

      const existingItem = await item(site);
      assert.equal((await declare(existingItem, { percent: 35 })).status, 201);
      await hold(site, existingItem);
      const redeclare = await declare(existingItem, { percent: 50, version: 1 });
      assert.equal(redeclare.status, 409);
      assert.equal(redeclare.body.code, 'ITP_HOLD_POINT_BLOCKING');
      const declarations = await call('GET', `/api/site-progress/${existingItem}/declarations`, { as: 'editor' });
      assert.equal(declarations.body[0].declared_percent, 35);
      assert.equal(declarations.body[0].version, 1);

      const witnessItem = await item(site);
      const witnessPoint = await witness(site, { site_progress_item_id: witnessItem });
      assert.equal(witnessPoint.status, 'planned');
      assert.equal((await declare(witnessItem, { percent: 45 })).status, 201);
      assert.equal((await auditRows(site)).length, 3);
    });

    await t.test('verified and rejected holds still block and only release unblocks', async () => {
      const site = await newSite('release gate');
      const itemId = await item(site);
      let point = await ready(await hold(site, itemId));
      point = await event(point, 'verified', { note: 'Synthetic verification' });
      assert.equal(point.status, 200);
      assert.equal(point.body.status, 'verified');
      assert.equal((await declare(itemId)).body.code, 'ITP_HOLD_POINT_BLOCKING');
      await passedWir(site, point.body);
      const released = await event(point.body, 'released', {}, 'owner');
      assert.equal(released.status, 200);
      assert.equal(released.body.releasedBy, released.body.verifiedBy);
      assert.equal((await declare(itemId)).status, 201);

      const rejectedItem = await item(site);
      const rejectedReady = await ready(await hold(site, rejectedItem));
      const rejected = await event(rejectedReady, 'rejected', { note: 'Synthetic rejection reason' });
      assert.equal(rejected.status, 200);
      assert.equal(rejected.body.status, 'rejected');
      assert.equal((await declare(rejectedItem)).body.code, 'ITP_HOLD_POINT_BLOCKING');
    });

    await t.test('validation, duplicate codes and the database hold requirement are explicit', async () => {
      const site = await newSite('validation');
      const itemId = await item(site);
      assert.equal((await create(site, { site_progress_item_id: itemId, acceptance_criteria: '' })).status, 400);
      assert.equal((await create(site, { site_progress_item_id: itemId, acceptance_criteria: undefined })).status, 400);
      assert.equal((await create(site, { site_progress_item_id: itemId, type: 'checkpoint' })).status, 400);
      assert.equal((await create(site, { type: 'hold' })).status, 400);

      const point = await hold(site, itemId, { code: 'ITP-DUPLICATE' });
      const duplicate = await create(site, { site_progress_item_id: itemId, code: 'ITP-DUPLICATE' });
      assert.equal(duplicate.status, 409);
      assert.equal(duplicate.body.code, 'ITP_POINT_CONFLICT');
      await assert.rejects(() => db.run(`INSERT INTO itp_points
        (id, site_id, code, type, title, acceptance_criteria, created_by, created_at, updated_at)
        VALUES (?, ?, 'ITP-NO-ITEM', 'hold', 'Synthetic', 'Synthetic criterion', ?, ?, ?)`,
      randomUUID(), site.id, auth.users.editor.id, at, at), /check/i);

      const edited = await call('PATCH', `/api/quality/itp-points/${point.id}`, {
        as: 'editor', body: { title: 'Synthetic corrected title', version: point.version },
      });
      assert.equal(edited.status, 200);
      assert.equal(edited.body.title, 'Synthetic corrected title');
      const immutable = await call('PATCH', `/api/quality/itp-points/${point.id}`, {
        as: 'editor', body: { site_progress_item_id: null, version: edited.body.version },
      });
      assert.equal(immutable.status, 409);
      assert.equal(immutable.body.code, 'ITP_POINT_LINK_IMMUTABLE');
      assert.equal((await detail(point.id)).body.siteProgressItemId, itemId);
    });

    await t.test('capability and creator exclusion separate verification from release', async () => {
      const site = await newSite('permissions');
      const itemId = await item(site);
      const point = await ready(await hold(site, itemId));
      const self = await event(point, 'verified', {}, 'editor');
      assert.equal(self.status, 403);
      assert.equal(self.body.code, 'ITP_POINT_CREATOR_EXCLUDED');
      assert.equal((await event(point, 'verified', {}, 'verifier')).status, 403);

      const verified = await event(point, 'verified', {}, 'owner');
      assert.equal(verified.status, 200);
      await passedWir(site, verified.body);
      const selfRelease = await event(verified.body, 'released', {}, 'editor');
      assert.equal(selfRelease.status, 403);
      const released = await event(verified.body, 'released', {}, 'owner');
      assert.equal(released.status, 200);
      assert.equal(released.body.verifiedBy, auth.users.owner.id);
      assert.equal(released.body.releasedBy, auth.users.owner.id);

      // An assigned S1 site manager gets the same existing verify capability.
      const managedReady = await ready(await hold(site, await item(site)));
      await db.run(`INSERT INTO site_role_assignments
        (id, site_id, user_id, role, valid_from, created_at, updated_at)
        VALUES (?, ?, ?, 'site_manager', '2020-01-01', ?, ?)`,
      randomUUID(), site.id, auth.users.viewer.id, at, at);
      const byManager = await event(managedReady, 'verified', {}, 'viewer');
      assert.equal(byManager.status, 200);
      assert.equal(byManager.body.verifiedBy, auth.users.viewer.id);
    });

    await t.test('place, activity and document references cannot cross sites and id reads are isolated', async () => {
      const site = await newSite('cross site');
      const other = await newSite('cross site other');
      const itemId = await item(site), foreignItem = await item(other);
      const placeId = await place(site), foreignPlace = await place(other);
      const revisionId = await revision(site), foreignRevision = await revision(other);

      const linked = await hold(site, itemId, { place_id: placeId, document_revision_id: revisionId });
      assert.equal(linked.placeId, placeId);
      assert.equal(linked.documentRevisionId, revisionId);
      for (const [field, value, code] of [
        ['site_progress_item_id', foreignItem, 'ITP_POINT_PROGRESS_ITEM_NOT_FOUND'],
        ['place_id', foreignPlace, 'ITP_POINT_PLACE_NOT_FOUND'],
        ['document_revision_id', foreignRevision, 'ITP_POINT_REVISION_NOT_FOUND'],
      ]) {
        const answer = await create(site, { site_progress_item_id: itemId, [field]: value });
        assert.equal(answer.status, 404, field);
        assert.equal(answer.body.code, code);
      }

      // The viewer remains a member of the other site only: all id routes hide
      // this point before judging state or module access.
      await db.run('DELETE FROM site_members WHERE site_id = ? AND user_id = ?', site.id, auth.users.viewer.id);
      assert.equal((await detail(linked.id)).status, 404);
      assert.equal((await detail(linked.id)).body.code, 'ITP_POINT_NOT_FOUND');
      const outsiderEvent = await event(linked, 'ready', {}, 'viewer');
      assert.equal(outsiderEvent.status, 404);
      const outsiderPatch = await call('PATCH', `/api/quality/itp-points/${linked.id}`, {
        as: 'viewer', body: { title: 'Synthetic outsider', version: linked.version },
      });
      assert.equal(outsiderPatch.status, 404);
    });

    await t.test('stale and concurrent transitions conflict and duplicate concurrent creates have one winner', async () => {
      const site = await newSite('concurrency');
      const itemId = await item(site);
      const point = await ready(await hold(site, itemId));
      const answers = await Promise.all([
        event(point, 'verified', {}, 'owner'),
        event(point, 'verified', {}, 'owner'),
      ]);
      assert.deepEqual(answers.map(answer => answer.status).sort(), [200, 409]);
      assert.equal(answers.find(answer => answer.status === 409).body.code, 'ITP_POINT_CONFLICT');
      const current = answers.find(answer => answer.status === 200).body;
      assert.equal((await detail(point.id, 'owner')).body.version, current.version);
      assert.equal((await detail(point.id, 'owner')).body.events.length, 3);

      const input = baseInput(site, { site_progress_item_id: itemId, code: 'ITP-RACE-CODE' });
      const creates = await Promise.all([
        call('POST', '/api/quality/itp-points', { as: 'editor', body: input }),
        call('POST', '/api/quality/itp-points', { as: 'editor', body: input }),
      ]);
      assert.deepEqual(creates.map(answer => answer.status).sort(), [201, 409]);
      assert.equal(creates.find(answer => answer.status === 409).body.code, 'ITP_POINT_CONFLICT');
    });

    await t.test('witness notification is non-blocking evidence and waiver requires reason and verify', async () => {
      const site = await newSite('witness');
      const itemId = await item(site);
      let point = await ready(await witness(site, { site_progress_item_id: itemId }));
      const notified = await event(point, 'notified', { note: 'Synthetic witness notification' }, 'editor');
      assert.equal(notified.status, 200);
      assert.equal(notified.body.status, 'ready');
      assert.equal((await declare(itemId)).status, 201);
      point = notified.body;
      assert.equal((await event(point, 'waived', {}, 'owner')).status, 400);
      assert.equal((await event(point, 'waived', { note: 'Synthetic waiver' }, 'verifier')).status, 403);
      const waived = await event(point, 'waived', { note: 'Synthetic witness absence agreed' }, 'owner');
      assert.equal(waived.status, 200);
      assert.equal(waived.body.status, 'released');
      assert.equal(waived.body.verifiedBy, null);
      assert.deepEqual(waived.body.events.map(row => row.event), ['created', 'ready', 'notified', 'waived']);

      const holdPoint = await ready(await hold(site, await item(site)));
      const holdWaiver = await event(holdPoint, 'waived', { note: 'Synthetic invalid hold waiver' }, 'owner');
      assert.equal(holdWaiver.status, 409);
      assert.equal(holdWaiver.body.code, 'ITP_POINT_TRANSITION');
      assert.equal((await detail(holdPoint.id)).body.status, 'ready');
    });

    await t.test('history is append-only, every act is audited and an audit failure rolls back all rows', async () => {
      const site = await newSite('history');
      const itemId = await item(site);
      let point = await ready(await hold(site, itemId));
      point = (await event(point, 'verified')).body;
      await passedWir(site, point);
      point = (await event(point, 'released')).body;
      const rows = await auditRows(site);
      assert.equal(rows.length, 4);
      assert.ok(rows.every(row => row.entity_id === point.id));
      assert.equal(rows.filter(row => row.action === 'create').length, 1);
      assert.equal(rows.filter(row => row.action === 'update').length, 3);
      assert.deepEqual(point.events.map(row => row.event), ['created', 'ready', 'verified', 'released']);
      await assert.rejects(() => db.run("UPDATE itp_point_events SET note = 'Synthetic rewrite' WHERE point_id = ?",
        point.id), /append-only/i);
      await assert.rejects(() => db.run('DELETE FROM itp_point_events WHERE point_id = ?', point.id), /append-only/i);
      if (driver === 'pg') {
        await assert.rejects(() => db.run('TRUNCATE itp_point_events'), /append-only|foreign key|cannot truncate/i);
      }

      const failing = {
        ...db,
        isUniqueViolation: error => db.isUniqueViolation(error),
        transaction: fn => db.transaction(tx => fn({
          ...tx,
          run: async (sql, ...args) => {
            if (/^INSERT INTO audit_events/.test(sql)) throw new Error('Synthetic ITP audit failure');
            return tx.run(sql, ...args);
          },
        })),
      };
      const newItem = await item(site);
      await assert.rejects(() => createItpPoint(failing, baseInput(site, {
        site_progress_item_id: newItem, code: 'ITP-AUDIT-ROLLBACK',
      }), auth.users.editor), /Synthetic ITP audit failure/);
      assert.equal(await db.get("SELECT id FROM itp_points WHERE site_id = ? AND code = 'ITP-AUDIT-ROLLBACK'", site.id), undefined);
      assert.deepEqual(await db.all(`SELECT e.* FROM itp_point_events e JOIN itp_points p ON p.id = e.point_id
        WHERE p.site_id = ? AND p.code = 'ITP-AUDIT-ROLLBACK'`, site.id), []);
    });

    await t.test('list filters and event reads use the quality module and write no audit rows', async () => {
      const site = await newSite('read');
      const point = await hold(site, await item(site), { code: 'ITP-LIST-HOLD' });
      const witnessPoint = await witness(site, { code: 'ITP-LIST-WITNESS' });
      const listed = await call('GET', `/api/quality/itp-points?site_id=${site.id}&type=hold`, { as: 'viewer' });
      assert.equal(listed.status, 200);
      assert.deepEqual(listed.body.map(row => row.id), [point.id]);
      const history = await call('GET', `/api/quality/itp-points/${witnessPoint.id}/events`, { as: 'viewer' });
      assert.equal(history.status, 200);
      assert.deepEqual(history.body.map(row => row.event), ['created']);
      assert.equal((await call('GET', `/api/quality/itp-points?site_id=${site.id}&type=invalid`, { as: 'viewer' })).status, 400);
      assert.equal((await call('GET', `/api/quality/itp-points?site_id=${site.id}&unexpected=1`, { as: 'viewer' })).status, 400);
      assert.equal((await auditRows(site)).length, 2);
    });
  });
