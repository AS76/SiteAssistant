import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { createServer } from '../server/http.mjs';
import { migrate } from '../server/migrations/index.mjs';
import { createSite } from '../server/repository.mjs';
import { reconcileWbsSource } from '../server/wbs.mjs';
import { translatePlaceholders } from '../server/storage/pg.mjs';
import { authFixture, requestListener } from './helpers/auth.mjs';
import { isPg, openSqliteTestDb, openTestDb } from './helpers/db.mjs';

const start = '2030-03-01T09:00:00.000Z';

async function pgliteDatabase() {
  const pg = new PGlite();
  const adapt = connection => ({
    exec: sql => connection.exec(sql),
    all: async (sql, ...values) => (await connection.query(translatePlaceholders(sql), values)).rows,
    get: async (sql, ...values) => (await connection.query(translatePlaceholders(sql), values)).rows[0],
    run: async (sql, ...values) => ({ rowCount: (await connection.query(translatePlaceholders(sql), values)).affectedRows }),
    isUniqueViolation: error => error.code === '23505',
  });
  const db = { ...adapt(pg), transaction: fn => pg.transaction(tx => fn(adapt(tx))) };
  await migrate(db, { driver: 'pg' });
  return { db, close: () => pg.close() };
}

async function database(t, driver) {
  const fixture = driver === 'sqlite' || isPg
    ? await (driver === 'sqlite' ? openSqliteTestDb : openTestDb)(':memory:')
    : await pgliteDatabase();
  t.after(fixture.close);
  return fixture.db;
}

function checked(t, response, status, code) {
  t.assert.equal(response.status, status, JSON.stringify(response.body));
  if (code) t.assert.equal(response.body.code, code);
  return response.body;
}

async function scheduleItem(db, site, row) {
  await db.run(`INSERT INTO project_structure
    (id, site_id, parent_id, wbs_code, description, level, sort_order, summary_task, planned_start,
     planned_finish, actual_start, planned_hours, progress_pct, section, plc_area, assigned_to, is_synthetic, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, FALSE, ?)`,
  row.id, site, row.parent_id ?? null, row.wbs_code, row.description, row.level, row.sort_order ?? null,
  row.summary_task ? 1 : 0, row.planned_start ?? null, row.planned_finish ?? null, row.actual_start ?? null,
  row.planned_hours ?? null, row.progress_pct ?? null, row.section ?? null, row.plc_area ?? null,
  row.assigned_to ?? null, start);
}

for (const driver of ['sqlite', 'pg']) {
  test(`schedule baselines and freezes ${driver === 'pg' && !isPg ? 'PGlite' : driver}`, async t => {
    const db = await database(t, driver);
    t.mock.timers.enable({ apis: ['Date'], now: new Date(start) });
    const site = await createSite(db, { code: `SCHED-${randomUUID().slice(0, 8)}`, name: 'Synthetic schedule site' });
    const { users, cookies } = await authFixture(db, site);
    const server = createServer(db);
    t.after(() => server.close());
    const request = requestListener(server);
    const base = `/api/sites/${site.id}/schedule`;
    const send = (path, { method = 'GET', body, cookie = cookies.owner } = {}) =>
      request(`${base}${path}`, { method, body, cookie });
    const createBaseline = (body, cookie) => send('/baselines', { method: 'POST', body, cookie });

    const root = randomUUID(), child = randomUUID();
    await scheduleItem(db, site.id, {
      id: root, wbs_code: '1', description: 'Synthetic summary', level: 0, sort_order: 1,
      summary_task: true, planned_start: '2030-03-02T08:00:00.000Z', planned_finish: '2030-03-10T17:00:00.000Z',
      planned_hours: 80, progress_pct: 10, section: 'Synthetic section', plc_area: 'Synthetic area',
      assigned_to: 'Example crew',
    });
    await scheduleItem(db, site.id, {
      id: child, parent_id: root, wbs_code: '1.1', description: 'Synthetic task', level: 1, sort_order: 1,
      summary_task: false, planned_start: '2030-03-02T08:00:00.000Z', planned_finish: '2030-03-05T17:00:00.000Z',
      actual_start: '2030-03-02T08:15:00.000Z', planned_hours: 24, progress_pct: 25,
    });

    let original, revised, firstFreeze, secondFreeze;

    await t.test('original baseline is explicit, immutable and does not freeze the current schedule', async () => {
      const refused = await createBaseline({ kind: 'original' }, cookies.viewer);
      checked(t, refused, 403, 'FORBIDDEN');

      original = checked(t, await createBaseline({ kind: 'original', label: 'Contract baseline' }), 201);
      t.assert.strictEqual(original.revision_no, 0);
      t.assert.strictEqual(original.kind, 'original');
      t.assert.strictEqual(original.item_count, 2);
      t.assert.strictEqual(original.items.length, 2);
      t.assert.match(original.schedule_digest, /^[0-9a-f]{64}$/);
      t.assert.strictEqual(original.items.find(item => item.schedule_item_id === root).archived, false);

      checked(t, await createBaseline({ kind: 'original' }), 409, 'BASELINE_EXISTS');

      const edited = await request(`/api/wbs/${child}`, {
        method: 'PATCH', cookie: cookies.owner, body: { description: 'Current schedule edit' },
      });
      checked(t, edited, 200);
      const overview = checked(t, await send(''), 200);
      t.assert.notStrictEqual(overview.current.schedule_digest, original.schedule_digest);
      t.assert.strictEqual(overview.changed_since_original, true);
      const detail = checked(t, await send(`/baselines/${original.id}`), 200);
      t.assert.strictEqual(detail.items.find(item => item.schedule_item_id === child).description, 'Synthetic task');
      t.assert.strictEqual(detail.matches_current, false);

      await t.assert.rejects(() => db.run("UPDATE schedule_baselines SET label = 'Changed' WHERE id = ?", original.id),
        /append-only/);
      await t.assert.rejects(() => db.run('DELETE FROM schedule_baseline_items WHERE baseline_id = ?', original.id),
        /append-only/);
    });

    await t.test('import reconciliation preserves baselines and never creates one', async () => {
      const beforeExport = await send(`/baselines/${original.id}/export`);
      checked(t, beforeExport, 200);
      await db.transaction(tx => reconcileWbsSource(tx, {
        site: site.id, id: child, values: { description: 'Imported task from source', planned_hours: 32 },
        scope: 'synthetic-scope', run: 'synthetic-run', user: users.owner,
      }));
      t.assert.strictEqual(Number((await db.get('SELECT COUNT(*) AS n FROM schedule_baselines WHERE site_id = ?', site.id)).n), 1);
      const detail = checked(t, await send(`/baselines/${original.id}`), 200);
      t.assert.strictEqual(detail.items.find(item => item.schedule_item_id === child).description, 'Synthetic task');
      t.assert.strictEqual(detail.items.find(item => item.schedule_item_id === child).planned_hours, 24);
      const afterExport = await send(`/baselines/${original.id}/export`);
      t.assert.deepStrictEqual(afterExport.body, beforeExport.body);

      revised = checked(t, await createBaseline({
        kind: 'revised', supersedes_id: original.id, label: 'Revised baseline',
        motivation: 'Formal incorporation of the imported source update.',
      }), 201);
      t.assert.strictEqual(revised.revision_no, 1);
      t.assert.strictEqual(revised.kind, 'revised');
      t.assert.strictEqual(revised.supersedes_id, original.id);
      // The local description override remains effective; the imported hours
      // are part of the new formal baseline. The original snapshot is unchanged.
      t.assert.strictEqual(revised.items.find(item => item.schedule_item_id === child).description,
        'Current schedule edit');
      t.assert.strictEqual(revised.items.find(item => item.schedule_item_id === child).planned_hours, 32);
      const history = checked(t, await send('/baselines'), 200);
      t.assert.deepStrictEqual(history.map(row => row.revision_no), [0, 1]);
      checked(t, await createBaseline({ kind: 'revised', supersedes_id: original.id, motivation: 'Stale branch.' }),
        409, 'BASELINE_REVISION_CONFLICT');
      checked(t, await createBaseline({ kind: 'revised', supersedes_id: revised.id }),
        400, 'VALIDATION_ERROR');
      t.assert.strictEqual(Number((await db.get('SELECT COUNT(*) AS n FROM schedule_baselines WHERE site_id = ?', site.id)).n), 2);
    });

    await t.test('freeze pins cutoff, time zone, baseline revision and KPI rules; corrections are revisions', async () => {
      firstFreeze = checked(t, await send('/freezes', {
        method: 'POST',
        body: {
          cutoff_at: start, time_zone: 'Europe/Rome', baseline_id: revised.id,
          kpi_rules: { zeta: 1, alpha: { b: 2, a: 1 } }, motivation: 'Synthetic monthly freeze.',
        },
      }), 201);
      t.assert.strictEqual(firstFreeze.freeze_no, 1);
      t.assert.strictEqual(firstFreeze.baseline_revision_no, 1);
      t.assert.strictEqual(firstFreeze.time_zone, 'Europe/Rome');
      t.assert.deepStrictEqual(firstFreeze.kpi_rules, { alpha: { a: 1, b: 2 }, zeta: 1 });
      t.assert.strictEqual(firstFreeze.schedule_digest,
        checked(t, await send(''), 200).current.schedule_digest);

      checked(t, await send('/freezes', {
        method: 'POST',
        body: { cutoff_at: start, time_zone: 'UTC', kpi_rules: { spi: 1 }, motivation: 'Second declaration.' },
      }), 409, 'FREEZE_EXISTS');

      checked(t, await request(`/api/wbs/${child}`, {
        method: 'PATCH', cookie: cookies.owner, body: { description: 'Post-freeze live edit' },
      }), 200);
      const frozen = checked(t, await send(`/freezes/${firstFreeze.id}`), 200);
      t.assert.strictEqual(frozen.items.find(item => item.schedule_item_id === child).description,
        'Current schedule edit');
      t.assert.strictEqual(frozen.items.find(item => item.schedule_item_id === child).planned_hours, 32);
      const overview = checked(t, await send(''), 200);
      t.assert.strictEqual(overview.changed_since_latest_freeze, true);

      const revisedAgain = checked(t, await createBaseline({
        kind: 'revised', supersedes_id: revised.id, motivation: 'Post-freeze correction baseline.',
      }), 201);
      secondFreeze = checked(t, await send('/freezes', {
        method: 'POST',
        body: {
          supersedes_id: firstFreeze.id, baseline_id: revisedAgain.id, cutoff_at: start,
          time_zone: 'Europe/Rome', kpi_rules: { spi: 1, note: 'Corrected declaration' },
          motivation: 'Correct the frozen KPI rules without rewriting the first declaration.',
        },
      }), 201);
      t.assert.strictEqual(secondFreeze.freeze_no, 2);
      t.assert.strictEqual(secondFreeze.supersedes_id, firstFreeze.id);
      t.assert.strictEqual(secondFreeze.baseline_revision_no, 2);
      t.assert.strictEqual(secondFreeze.items.find(item => item.schedule_item_id === child).description,
        'Post-freeze live edit');
      const stillFirst = checked(t, await send(`/freezes/${firstFreeze.id}`), 200);
      t.assert.strictEqual(stillFirst.motivation, 'Synthetic monthly freeze.');

      checked(t, await send('/freezes', {
        method: 'POST',
        body: { cutoff_at: start, time_zone: 'Not/AZone', kpi_rules: { spi: 1 }, motivation: 'Invalid zone.' },
      }), 400, 'VALIDATION_ERROR');
      checked(t, await send('/freezes', {
        method: 'POST',
        body: { cutoff_at: start, time_zone: 'UTC', kpi_rules: {}, motivation: 'Empty rules.' },
      }), 400, 'VALIDATION_ERROR');

      await t.assert.rejects(() => db.run("UPDATE schedule_freezes SET time_zone = 'UTC' WHERE id = ?", firstFreeze.id),
        /append-only/);
      await t.assert.rejects(() => db.run('DELETE FROM schedule_freeze_items WHERE freeze_id = ?', firstFreeze.id),
        /append-only/);
    });

    await t.test('exports are byte-reproducible and keep baseline, current and snapshot distinct', async () => {
      const baselineExport = await send(`/baselines/${original.id}/export`);
      const baselineExportAgain = await send(`/baselines/${original.id}/export`);
      checked(t, baselineExport, 200);
      t.assert.deepStrictEqual(baselineExportAgain.body, baselineExport.body);
      t.assert.strictEqual(baselineExport.headers['x-content-sha256'],
        baselineExportAgain.headers['x-content-sha256']);
      t.assert.match(baselineExport.headers['content-disposition'], /schedule-baseline-r0\.json/);
      const baselineDocument = JSON.parse(baselineExport.body.toString('utf8'));
      t.assert.strictEqual(baselineDocument.format, 'siteassistant.schedule-baseline.v1');
      t.assert.strictEqual(baselineDocument.baseline.schedule_digest, original.schedule_digest);

      const freezeExport = await send(`/freezes/${firstFreeze.id}/export`);
      const freezeExportAgain = await send(`/freezes/${firstFreeze.id}/export`);
      checked(t, freezeExport, 200);
      t.assert.deepStrictEqual(freezeExportAgain.body, freezeExport.body);
      const freezeDocument = JSON.parse(freezeExport.body.toString('utf8'));
      t.assert.strictEqual(freezeDocument.format, 'siteassistant.schedule-freeze.v1');
      t.assert.strictEqual(freezeDocument.freeze.schedule_digest, firstFreeze.schedule_digest);

      const revisedExport = await send(`/baselines/${revised.id}/export`);
      checked(t, revisedExport, 200);
      t.assert.notDeepStrictEqual(revisedExport.body, baselineExport.body);
      const overview = checked(t, await send(''), 200);
      t.assert.notStrictEqual(overview.current.schedule_digest, original.schedule_digest);
      t.assert.strictEqual(overview.latest_freeze.schedule_digest, secondFreeze.schedule_digest);
      t.assert.strictEqual(overview.changed_since_latest_freeze, false);

      // A later live edit cannot rewrite any captured export.
      checked(t, await request(`/api/wbs/${child}`, {
        method: 'PATCH', cookie: cookies.owner, body: { description: 'Later live edit' },
      }), 200);
      const afterEdit = await send(`/baselines/${original.id}/export`);
      t.assert.deepStrictEqual(afterEdit.body, baselineExport.body);
      const afterEditFreeze = await send(`/freezes/${firstFreeze.id}/export`);
      t.assert.deepStrictEqual(afterEditFreeze.body, freezeExport.body);
    });

    await t.test('snapshot hashing and export use one locale-independent order', async () => {
      const upper = randomUUID(), lower = randomUUID();
      await scheduleItem(db, site.id, {
        id: upper, wbs_code: 'A', description: 'Synthetic upper-case order', level: 0, sort_order: 1,
      });
      await scheduleItem(db, site.id, {
        id: lower, wbs_code: 'a', description: 'Synthetic lower-case order', level: 0, sort_order: 1,
      });

      const latest = checked(t, await send('/baselines'), 200).at(-1);
      const ordered = checked(t, await createBaseline({
        kind: 'revised', supersedes_id: latest.id,
        motivation: 'Synthetic baseline for canonical item ordering.',
      }), 201);
      const exported = await send(`/baselines/${ordered.id}/export`);
      checked(t, exported, 200);
      const document = JSON.parse(exported.body.toString('utf8'));
      t.assert.deepStrictEqual(document.items.slice(0, 3).map(item => item.wbs_code), ['1', 'A', 'a']);
      t.assert.match(ordered.schedule_digest, /^[0-9a-f]{64}$/);
    });
  });
}
