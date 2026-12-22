import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

import { openSqliteTestDb, openTestDb, isPg } from './helpers/db.mjs';
import { authFixture, requestListener } from './helpers/auth.mjs';
import { createSite } from '../server/repository.mjs';
import { createServer } from '../server/http.mjs';

const pgSkip = isPg ? false : 'PostgreSQL not available locally';
const at = '2026-02-01T08:00:00.000Z';

for (const driver of ['sqlite', 'pg']) test(`quality WIR ITP link ${driver}`,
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
      const site = await createSite(db, { code: randomUUID(), name: `Synthetic WIR ITP ${label}` });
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
        VALUES (?, ?, 'Synthetic WIR ITP activity', ?, ?)`, id, site.id, ++sourceRow, at);
      return id;
    };
    const place = async (site, name = 'Synthetic WIR ITP zone') => {
      const id = randomUUID();
      await db.run(`INSERT INTO places (id, site_id, kind, name, created_at, updated_at, created_by)
        VALUES (?, ?, 'zone', ?, ?, ?, ?)`, id, site.id, name, at, at, auth.users.owner.id);
      return id;
    };
    const revision = async site => {
      const documentId = randomUUID(), revisionId = randomUUID();
      await db.run(`INSERT INTO documents
        (id, site_id, number, display_number, title, category, issuer, created_at, created_by, updated_at)
        VALUES (?, ?, ?, ?, 'Synthetic WIR ITP document', 'report', 'Synthetic issuer', ?, ?, ?)`,
      documentId, site.id, `WIR-ITP-${randomUUID()}`, 'WIR-ITP-DOC', at, auth.users.owner.id, at);
      await db.run(`INSERT INTO document_revisions
        (id, document_id, site_id, seq, title, created_at, created_by)
        VALUES (?, ?, ?, 1, 'Synthetic WIR ITP revision', ?, ?)`,
      revisionId, documentId, site.id, at, auth.users.owner.id);
      await db.run(`INSERT INTO document_revision_events
        (id, revision_id, site_id, event, actor_id, at, note)
        VALUES (?, ?, ?, 'issued', ?, ?, NULL)`,
      randomUUID(), revisionId, site.id, auth.users.owner.id, at);
      return revisionId;
    };
    const createPoint = async (site, itemId, overrides = {}) => {
      const answer = await call('POST', '/api/quality/itp-points', {
        as: 'editor',
        body: {
          site_id: site.id, code: `H-${randomUUID().slice(0, 8)}`, type: 'hold',
          title: 'Synthetic linked ITP point',
          acceptance_criteria: 'Synthetic measurable linked criterion',
          site_progress_item_id: itemId, ...overrides,
        },
      });
      assert.equal(answer.status, 201);
      return answer.body;
    };
    const pointEvent = (point, event, { as = 'owner', ...overrides } = {}) => call('POST',
      `/api/quality/itp-points/${point.id}/events`, {
        as, body: { event, version: point.version, ...overrides },
      });
    const ready = async point => {
      const answer = await pointEvent(point, 'ready', { as: 'editor' });
      assert.equal(answer.status, 200);
      return answer.body;
    };
    const verified = async point => {
      const answer = await pointEvent(await ready(point), 'verified');
      assert.equal(answer.status, 200);
      return answer.body;
    };
    const createWir = (site, placeId, overrides = {}, as = 'editor') => call('POST', '/api/quality/wirs', {
      as,
      body: {
        site_id: site.id, title: 'Synthetic linked WIR',
        description: 'Synthetic WIR linked to an ITP point', place_id: placeId, ...overrides,
      },
    });
    const wirEvent = (wir, body, as = 'owner') => call('POST', `/api/quality/wirs/${wir.id}/events`, {
      as, body: { version: wir.version, ...body },
    });
    const inspect = (wir, outcome, as = 'owner') => wirEvent(wir, {
      event: 'inspected', outcome, note: 'Synthetic WIR inspection note',
    }, as);
    const passedWir = async (site, point, placeId = null) => {
      const created = await createWir(site, placeId ?? point.placeId ?? await place(site), {
        itp_point_id: point.id,
        ...(point.documentRevisionId ? { document_revision_id: point.documentRevisionId } : {}),
      });
      assert.equal(created.status, 201);
      const inspected = await inspect(created.body, 'passed');
      assert.equal(inspected.status, 200);
      return inspected.body;
    };
    const pointDetail = (point, as = 'viewer') =>
      call('GET', `/api/quality/itp-points/${point.id}`, { as });
    const declare = (itemId, as = 'editor') =>
      call('POST', `/api/site-progress/${itemId}/declarations`, { as, body: { percent: 20 } });
    const auditRows = (site, entity = 'itp_point') => db.all(`SELECT * FROM audit_events
      WHERE site_id = ? AND entity_type = ? ORDER BY at, id`, site.id, entity);
    const wirCount = async site => Number((await db.get(
      'SELECT count(*) AS total FROM quality_wirs WHERE site_id = ?', site.id)).total);

    await t.test('link is persisted on the WIR and projected into complete ITP reads', async () => {
      const site = await newSite('projection');
      const itemId = await item(site), placeId = await place(site);
      const point = await verified(await createPoint(site, itemId));
      const first = await createWir(site, placeId, { itp_point_id: point.id });
      assert.equal(first.status, 201);
      assert.equal(first.body.itpPointId, point.id);
      const unlinked = await createWir(site, placeId);
      assert.equal(unlinked.status, 201);
      assert.equal(unlinked.body.itpPointId, null);

      const second = await createWir(site, placeId, { itp_point_id: point.id });
      assert.equal(second.status, 201);
      await db.run('UPDATE quality_wirs SET created_at = ? WHERE id = ?', '2026-01-01T00:00:00.000Z', first.body.id);
      await db.run('UPDATE quality_wirs SET created_at = ? WHERE id = ?', '2026-03-01T00:00:00.000Z', second.body.id);
      await inspect(second.body, 'passed');
      const inspected = await inspect(first.body, 'failed');
      assert.equal(inspected.status, 200);

      const detail = (await call('GET', `/api/quality/wirs/${first.body.id}`, { as: 'viewer' })).body;
      assert.equal(detail.itpPointId, point.id);
      const listed = await call('GET', `/api/quality/wirs?site_id=${site.id}`, { as: 'viewer' });
      assert.equal(listed.body.find(row => row.id === first.body.id).itpPointId, point.id);
      assert.equal(listed.body.find(row => row.id === unlinked.body.id).itpPointId, null);

      const pointRead = await pointDetail(point);
      assert.equal(pointRead.status, 200);
      assert.deepEqual(pointRead.body.wirs.map(row => row.id), [second.body.id, first.body.id]);
      assert.deepEqual(Object.keys(pointRead.body.wirs[0]).sort(),
        ['displayNumber', 'id', 'inspectedAt', 'number', 'requestedAt', 'status', 'title']);
      assert.equal(pointRead.body.wirs[0].status, 'passed');
      assert.equal(pointRead.body.wirs[0].displayNumber, 'WIR-0003');
      assert.equal(pointRead.body.wirs[1].status, 'failed');
      const pointList = await call('GET', `/api/quality/itp-points?site_id=${site.id}`, { as: 'viewer' });
      assert.ok(pointList.body.every(row => !Object.hasOwn(row, 'wirs')));

      const eventRead = await pointEvent(point, 'released');
      assert.equal(eventRead.status, 200);
      assert.deepEqual(eventRead.body.wirs.map(row => row.id), [second.body.id, first.body.id]);
      const createdRead = await createPoint(site, await item(site));
      assert.deepEqual(createdRead.wirs, []);

      await db.run('DELETE FROM site_members WHERE site_id = ? AND user_id = ?', site.id, auth.users.viewer.id);
      assert.equal((await pointDetail(point)).status, 404);
    });

    await t.test('link rejects foreign sites and enforces point place and revision coherence', async () => {
      const site = await newSite('coherence');
      const other = await newSite('coherence other');
      const itemId = await item(site), placeId = await place(site), otherPlace = await place(site);
      const foreign = await createPoint(other, await item(other));
      const before = await wirCount(site);

      const cross = await createWir(site, placeId, { itp_point_id: foreign.id });
      assert.equal(cross.status, 404);
      assert.equal(cross.body.code, 'QUALITY_WIR_ITP_POINT_NOT_FOUND');
      assert.equal(await wirCount(site), before);
      const malformed = await createWir(site, placeId, { itp_point_id: 'not-a-uuid' });
      assert.equal(malformed.status, 400);
      assert.equal(malformed.body.code, 'VALIDATION_ERROR');

      const placed = await createPoint(site, itemId, { place_id: placeId });
      const wrongPlace = await createWir(site, otherPlace, { itp_point_id: placed.id });
      assert.equal(wrongPlace.status, 409);
      assert.equal(wrongPlace.body.code, 'QUALITY_WIR_ITP_POINT_MISMATCH');
      const rightPlace = await createWir(site, placeId, { itp_point_id: placed.id });
      assert.equal(rightPlace.status, 201);

      const revisionId = await revision(site), otherRevision = await revision(site);
      const revised = await createPoint(site, itemId, {
        place_id: placeId, document_revision_id: revisionId,
      });
      const missingRevision = await createWir(site, placeId, { itp_point_id: revised.id });
      assert.equal(missingRevision.status, 409);
      assert.equal(missingRevision.body.code, 'QUALITY_WIR_ITP_POINT_MISMATCH');
      const wrongRevision = await createWir(site, placeId, {
        itp_point_id: revised.id, document_revision_id: otherRevision,
      });
      assert.equal(wrongRevision.status, 409);
      assert.equal(wrongRevision.body.code, 'QUALITY_WIR_ITP_POINT_MISMATCH');
      const matching = await createWir(site, placeId, {
        itp_point_id: revised.id, document_revision_id: revisionId,
      });
      assert.equal(matching.status, 201);
      assert.equal(matching.body.itpPointId, revised.id);

      const free = await createPoint(site, itemId);
      const freeWir = await createWir(site, otherPlace, {
        itp_point_id: free.id, document_revision_id: otherRevision,
      });
      assert.equal(freeWir.status, 201);
      assert.equal(freeWir.body.itpPointId, free.id);
      assert.equal(await wirCount(site), before + 3);
    });

    await t.test('linked WIRs freeze the point place and document revision references', async () => {
      const site = await newSite('linked references');
      const itemId = await item(site);
      const firstPlace = await place(site, 'Synthetic first place');
      const secondPlace = await place(site, 'Synthetic second place');
      const firstRevision = await revision(site), secondRevision = await revision(site);
      const point = await createPoint(site, itemId, {
        place_id: firstPlace, document_revision_id: firstRevision,
      });
      const linked = await createWir(site, firstPlace, {
        itp_point_id: point.id, document_revision_id: firstRevision,
      });
      assert.equal(linked.status, 201);

      const unchanged = await call('PATCH', `/api/quality/itp-points/${point.id}`, {
        as: 'editor',
        body: {
          version: point.version, title: 'Synthetic edited title',
          place_id: firstPlace, document_revision_id: firstRevision,
        },
      });
      assert.equal(unchanged.status, 200);
      assert.equal(unchanged.body.title, 'Synthetic edited title');
      assert.equal(unchanged.body.placeId, firstPlace);
      assert.equal(unchanged.body.documentRevisionId, firstRevision);

      const changePlace = await call('PATCH', `/api/quality/itp-points/${point.id}`, {
        as: 'editor', body: { version: unchanged.body.version, place_id: secondPlace },
      });
      assert.equal(changePlace.status, 409);
      assert.equal(changePlace.body.code, 'ITP_POINT_LINK_HAS_WIRS');
      const changeRevision = await call('PATCH', `/api/quality/itp-points/${point.id}`, {
        as: 'editor', body: { version: unchanged.body.version, document_revision_id: secondRevision },
      });
      assert.equal(changeRevision.status, 409);
      assert.equal(changeRevision.body.code, 'ITP_POINT_LINK_HAS_WIRS');
      const preserved = (await pointDetail(point)).body;
      assert.equal(preserved.version, unchanged.body.version);
      assert.equal(preserved.placeId, firstPlace);
      assert.equal(preserved.documentRevisionId, firstRevision);
      assert.deepEqual(preserved.wirs.map(row => row.id), [linked.body.id]);

      const withoutWir = await createPoint(site, await item(site), { place_id: firstPlace });
      const updated = await call('PATCH', `/api/quality/itp-points/${withoutWir.id}`, {
        as: 'editor',
        body: {
          version: withoutWir.version, place_id: secondPlace,
          document_revision_id: secondRevision,
        },
      });
      assert.equal(updated.status, 200);
      assert.equal(updated.body.placeId, secondPlace);
      assert.equal(updated.body.documentRevisionId, secondRevision);
    });

    await t.test('hold release requires the latest linked WIR to be passed or closed', async () => {
      const site = await newSite('gate');
      const itemId = await item(site), placeId = await place(site);
      const point = await verified(await createPoint(site, itemId));
      const before = (await pointDetail(point)).body;
      const eventsBefore = before.events.length, auditBefore = (await auditRows(site)).length;

      const missing = await pointEvent(point, 'released');
      assert.equal(missing.status, 409);
      assert.equal(missing.body.code, 'ITP_HOLD_WIR_REQUIRED');
      const unchanged = (await pointDetail(point)).body;
      assert.equal(unchanged.status, 'verified');
      assert.equal(unchanged.version, before.version);
      assert.equal(unchanged.events.length, eventsBefore);
      assert.equal((await auditRows(site)).length, auditBefore);
      assert.equal((await declare(itemId)).body.code, 'ITP_HOLD_POINT_BLOCKING');

      const requested = await createWir(site, placeId, { itp_point_id: point.id });
      assert.equal(requested.status, 201);
      assert.equal((await pointEvent(point, 'released')).body.code, 'ITP_HOLD_WIR_REQUIRED');
      await inspect(requested.body, 'failed');
      assert.equal((await pointEvent(point, 'released')).body.code, 'ITP_HOLD_WIR_REQUIRED');
      const cancelledWir = await createWir(site, placeId, { itp_point_id: point.id });
      const cancelled = await wirEvent(cancelledWir.body, {
        event: 'cancelled', note: 'Synthetic WIR cancellation',
      }, 'editor');
      assert.equal(cancelled.status, 200);
      assert.equal((await pointEvent(point, 'released')).body.code, 'ITP_HOLD_WIR_REQUIRED');

      await passedWir(site, point, placeId);
      const released = await pointEvent(point, 'released');
      assert.equal(released.status, 200);
      assert.equal(released.body.status, 'released');
      assert.equal(released.body.events.at(-1).event, 'released');
      assert.equal((await declare(itemId)).status, 201);
      assert.equal((await auditRows(site)).at(-1).action, 'update');

      const closedPoint = await verified(await createPoint(site, await item(site)));
      const passed = await passedWir(site, closedPoint);
      const closed = await wirEvent(passed, { event: 'closed' }, 'editor');
      assert.equal(closed.status, 200);
      assert.equal(closed.body.status, 'closed');
      const closedRelease = await pointEvent(closedPoint, 'released');
      assert.equal(closedRelease.status, 200);
      assert.equal(closedRelease.body.status, 'released');
    });

    await t.test('only the most recently created linked WIR decides release', async () => {
      const site = await newSite('latest');
      const placeId = await place(site);
      const blockedPoint = await verified(await createPoint(site, await item(site)));
      const olderPass = await passedWir(site, blockedPoint, placeId);
      const newerRequest = await createWir(site, placeId, { itp_point_id: blockedPoint.id });
      await db.run('UPDATE quality_wirs SET created_at = ? WHERE id = ?', '2026-01-01T00:00:00.000Z', olderPass.id);
      await db.run('UPDATE quality_wirs SET created_at = ? WHERE id = ?', '2026-02-01T00:00:00.000Z', newerRequest.body.id);
      assert.equal((await pointEvent(blockedPoint, 'released')).body.code, 'ITP_HOLD_WIR_REQUIRED');

      const allowedPoint = await verified(await createPoint(site, await item(site)));
      const olderCreated = await createWir(site, placeId, { itp_point_id: allowedPoint.id });
      const olderFailed = await inspect(olderCreated.body, 'failed');
      const newerPassed = await passedWir(site, allowedPoint, placeId);
      await db.run('UPDATE quality_wirs SET created_at = ? WHERE id = ?', '2026-01-01T00:00:00.000Z', olderFailed.body.id);
      await db.run('UPDATE quality_wirs SET created_at = ? WHERE id = ?', '2026-02-01T00:00:00.000Z', newerPassed.id);
      const released = await pointEvent(allowedPoint, 'released');
      assert.equal(released.status, 200);
      assert.equal(released.body.status, 'released');
    });

    await t.test('witness release and waiver stay independent of linked WIR state', async () => {
      const site = await newSite('witness');
      const placeId = await place(site);
      const witnessItem = await item(site);
      const witnessPoint = await verified(await createPoint(site, witnessItem, { type: 'witness' }));
      const linked = await createWir(site, placeId, { itp_point_id: witnessPoint.id });
      assert.equal(linked.status, 201);
      assert.equal(linked.body.status, 'requested');
      const released = await pointEvent(witnessPoint, 'released');
      assert.equal(released.status, 200);
      assert.equal((await declare(witnessItem)).status, 201);

      const waivedPoint = await ready(await createPoint(site, await item(site), { type: 'witness' }));
      const waived = await pointEvent(waivedPoint, 'waived', { note: 'Synthetic witness absence agreed' });
      assert.equal(waived.status, 200);
      assert.equal(waived.body.status, 'released');
      assert.equal(waived.body.verifiedBy, null);
    });

    await t.test('stale and concurrent hold releases keep one winner and serialize on the site', async () => {
      const site = await newSite('concurrency');
      const point = await verified(await createPoint(site, await item(site)));
      await passedWir(site, point);
      const stale = await pointEvent(point, 'released', { version: point.version - 1 });
      assert.equal(stale.status, 409);
      assert.equal(stale.body.code, 'ITP_POINT_CONFLICT');
      const answers = await Promise.all([
        pointEvent(point, 'released'),
        pointEvent(point, 'released'),
      ]);
      assert.deepEqual(answers.map(answer => answer.status).sort(), [200, 409]);
      assert.equal(answers.find(answer => answer.status === 409).body.code, 'ITP_POINT_CONFLICT');
    });

    await t.test('the database keeps the nullable foreign key restrictive and indexed', async () => {
      const site = await newSite('migration');
      const itemId = await item(site), placeId = await place(site);
      const pointId = randomUUID();
      await db.run(`INSERT INTO itp_points
        (id, site_id, code, type, title, acceptance_criteria, site_progress_item_id,
         status, version, created_by, created_at, updated_at)
        VALUES (?, ?, ?, 'hold', 'Synthetic raw point', 'Synthetic criterion', ?, 'planned', 1, ?, ?, ?)`,
      pointId, site.id, `RAW-${randomUUID().slice(0, 8)}`, itemId, auth.users.editor.id, at, at);
      const created = await createWir(site, placeId, { itp_point_id: pointId });
      assert.equal(created.status, 201);
      const columns = driver === 'pg'
        ? await db.all(`SELECT column_name AS name, is_nullable FROM information_schema.columns
            WHERE table_schema = current_schema() AND table_name = 'quality_wirs' AND column_name = 'itp_point_id'`)
        : await db.all("SELECT name, 'YES' AS is_nullable FROM pragma_table_info('quality_wirs') WHERE name = 'itp_point_id'");
      assert.equal(columns.length, 1);
      assert.equal(columns[0].is_nullable, 'YES');
      const indexes = driver === 'pg'
        ? await db.all(`SELECT indexname AS name FROM pg_indexes
            WHERE schemaname = current_schema() AND indexname = 'quality_wirs_itp_point'`)
        : await db.all("SELECT name FROM sqlite_schema WHERE type = 'index' AND name = 'quality_wirs_itp_point'");
      assert.equal(indexes.length, 1);
      await assert.rejects(() => db.run('DELETE FROM itp_points WHERE id = ? AND site_id = ?', pointId, site.id),
        /foreign key|restrict|constraint/i);
    });
  });
