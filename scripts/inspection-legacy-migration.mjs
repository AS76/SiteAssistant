import { createHash, randomUUID } from 'node:crypto';
import { readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { isDeepStrictEqual, parseArgs } from 'node:util';
import { appendAuditEvent } from '../server/audit.mjs';
import { exactInspectionSnapshotSql } from '../server/hse-templates.mjs';
import { idempotentResponse, replayIdempotentResponse } from '../server/idempotency.mjs';
import { uuid } from '../server/place-asset-scope.mjs';
import { PgStorage, SqliteStorage } from '../server/storage/index.mjs';

const APPLY_ROUTE = 'cli:inspection-legacy-migration:apply';
const LEGACY_SOURCE = 'legacy_migration_cli';
// Audit requires a UUID actor. The nil UUID identifies the CLI without a user account.
const CLI_ACTOR = '00000000-0000-0000-0000-000000000000';
const REPORT_VERSION = 1;
const MODES = ['inventory', 'dry-run', 'apply', 'rollback'];
const TEMPLATE_FIELDS = ['template_id', 'template_code', 'template_version', 'template_content_hash'];
const LINK_FIELDS = [...TEMPLATE_FIELDS, 'legacy_source', 'legacy_id'];

export function guardDatabaseTarget(location, configuredUrl) {
  if (typeof location !== 'string' || !location.trim()) throw new Error('--db is required.');
  if (configuredUrl !== undefined && configuredUrl !== location) {
    throw new Error('--db must match DATABASE_URL when it is set.');
  }
  if (!/^[a-z][a-z0-9+.-]*:/i.test(location.trim()) && !/^\s*\w+\s*=/.test(location)) {
    return { driver: 'sqlite', location };
  }

  let databaseName;
  try {
    const url = new URL(location);
    if (!['postgres:', 'postgresql:'].includes(url.protocol)) throw new Error();
    databaseName = decodeURIComponent(url.pathname.slice(1));
    if (!/^\/[^/]+$/.test(url.pathname) || !databaseName || /[/\0]/.test(databaseName) ||
        ['database', 'dbname', 'db'].some(key => url.searchParams.has(key))) throw new Error();
  } catch {
    throw new Error('--db must be a SQLite path or a PostgreSQL URL with an explicit database name in its path.');
  }
  if (databaseName === 'siteassistant') throw new Error('Refusing the operational database siteassistant.');
  return { driver: 'pg', location, databaseName };
}

function parseOptions(argv, env) {
  const { values } = parseArgs({ args: argv, options: {
    db: { type: 'string' }, site: { type: 'string', multiple: true },
    key: { type: 'string' }, report: { type: 'string' },
    ...Object.fromEntries(MODES.map(mode => [mode, { type: 'boolean' }])),
  } });
  const modes = MODES.filter(mode => values[mode]);
  if (modes.length !== 1) throw new Error('Select exactly one of --inventory, --dry-run, --apply or --rollback.');
  const [mode] = modes;
  if (values.site?.length !== 1) throw new Error('Provide exactly one --site <siteId>.');
  const siteId = uuid(values.site[0], '--site');
  if (mode !== 'apply' && values.key !== undefined) throw new Error('--key is only used with --apply.');
  const key = mode === 'apply' ? uuid(values.key, '--key') : undefined;
  if ((mode !== 'inventory' || values.report !== undefined) && !values.report?.trim()) {
    throw new Error('--report <file> is required for this invocation.');
  }
  const reportPath = values.report && resolve(values.report);
  const outputPath = mode === 'rollback' ? `${reportPath}.rollback.json` : reportPath;
  return { ...guardDatabaseTarget(values.db, env.DATABASE_URL), siteId, mode, key, reportPath, outputPath };
}

// Open an existing database with neither migrations nor catalogue seeding.
async function openDatabase({ driver, location, databaseName, outputPath, mode }) {
  if (driver === 'pg') {
    const db = new PgStorage(location, { schema: 'app' });
    try {
      const row = await db.get('SELECT current_database() AS name');
      if (row?.name !== databaseName || row.name === 'siteassistant') {
        throw new Error('Refusing PostgreSQL connection with an unexpected database name.');
      }
      return db;
    } catch (cause) {
      await db.close();
      throw cause;
    }
  }

  const dbPath = await realpath(location);
  if (outputPath) {
    const requestedPath = join(await realpath(dirname(resolve(location))), basename(location));
    const protectedPaths = [dbPath, requestedPath].flatMap(path => ['', '-wal', '-shm', '-journal'].map(suffix => path + suffix));
    if (protectedPaths.includes(outputPath)) throw new Error('Report path overlaps the SQLite database.');
  }
  return new SqliteStorage(dbPath, { readOnly: mode === 'inventory' || mode === 'dry-run' });
}

function reportHeader(mode, siteId) {
  return { schemaVersion: REPORT_VERSION, mode, siteId };
}

function linkValues(row) {
  return Object.fromEntries(LINK_FIELDS.map(field => [field, row[field]]));
}

async function scanSite(db, siteId) {
  const rows = await db.all(`SELECT inspection.id, ${LINK_FIELDS.map(field => `inspection.${field}`).join(', ')},
      (SELECT COUNT(*) FROM hse_inspection_items AS answer WHERE answer.inspection_id = inspection.id) AS item_count,
      template.id AS matched_id, template.code AS matched_code, template.version AS matched_version,
      template.content_hash AS matched_content_hash
    FROM sites AS site
    LEFT JOIN hse_inspections AS inspection ON inspection.site_id = site.id
    LEFT JOIN form_templates AS template ON inspection.id IS NOT NULL
      AND template.version = 1 AND template.id = 'tpl_' || template.code || '_v1'
      AND ${exactInspectionSnapshotSql}
    WHERE site.id = ? ORDER BY inspection.id, template.id`, siteId);
  if (!rows.length) throw new Error('Site not found.');

  const inspections = new Map();
  for (const row of rows) {
    if (row.id === null) continue;
    if (!inspections.has(row.id)) {
      inspections.set(row.id, { id: row.id, itemCount: Number(row.item_count), previous: linkValues(row), matches: [] });
    }
    if (row.matched_id !== null) {
      inspections.get(row.id).matches.push({
        template_id: row.matched_id, template_code: row.matched_code,
        template_version: row.matched_version, template_content_hash: row.matched_content_hash,
      });
    }
  }

  const before = { total: inspections.size, templateLinked: 0, unlinked: 0, exactSnapshotMatches: 0, linkable: 0 };
  const anomalyIds = { no_template_match: [], no_items: [] };
  const inventory = [], linkable = [];
  for (const { id, itemCount, previous, matches } of inspections.values()) {
    const templateId = previous.template_id;
    const exactSnapshotTemplateCodes = itemCount ? matches.map(match => match.template_code) : [];
    if (exactSnapshotTemplateCodes.length) before.exactSnapshotMatches++;
    let classification = 'template_linked';
    if (templateId !== null) {
      before.templateLinked++;
    } else {
      before.unlinked++;
      if (itemCount && matches.length === 1) {
        classification = 'linkable';
        linkable.push({ id, previous, template: matches[0] });
      } else {
        const anomaly = itemCount ? 'no_template_match' : 'no_items';
        classification = `anomaly:${anomaly}`;
        anomalyIds[anomaly].push(id);
      }
    }
    inventory.push({ id, itemCount, templateId, exactSnapshotTemplateCodes, classification });
  }
  before.linkable = linkable.length;
  const anomalies = Object.fromEntries(Object.entries(anomalyIds).map(([name, rowIds]) =>
    [name, { count: rowIds.length, rowIds }]));
  return { before, anomalies, inventory, linkable };
}

async function lockSite(tx, siteId, driver) {
  // SQLite serializes writes. On PostgreSQL, share the application's site lock.
  const lock = driver === 'pg' ? ' FOR UPDATE' : '';
  if (!await tx.get(`SELECT id FROM sites WHERE id = ?${lock}`, siteId)) throw new Error('Site not found.');
}

async function updateLink(tx, siteId, { id, before, after }, mode) {
  const result = await tx.run(`UPDATE hse_inspections SET ${LINK_FIELDS.map(field => `${field} = ?`).join(', ')}
    WHERE id = ? AND site_id = ? AND ${LINK_FIELDS.map(field => `${field} IS NOT DISTINCT FROM ?`).join(' AND ')}`,
  ...LINK_FIELDS.map(field => after[field]), id, siteId, ...LINK_FIELDS.map(field => before[field]));
  if (result.rowCount !== 1) throw new Error(`Inspection ${id} is missing or its template or legacy fields changed.`);

  const identity = { id, site_id: siteId };
  await appendAuditEvent(tx, {
    entityType: 'hse_inspection', action: 'update', actor: CLI_ACTOR,
    before: { ...identity, ...before }, after: { ...identity, ...after }, note: `${LEGACY_SOURCE}:${mode}`,
  });
}

function applyRequest(siteId, key) {
  const requestHash = createHash('sha256').update(siteId).digest('hex');
  return { route: APPLY_ROUTE, key, requestHash };
}

async function apply(db, { siteId, key, driver }) {
  const { body } = await idempotentResponse(db, { ...applyRequest(siteId, key), status: 200 }, async tx => {
    await lockSite(tx, siteId, driver);
    const { before, anomalies, linkable } = await scanSite(tx, siteId);
    const rows = linkable.map(({ id, previous, template }) => ({
      id, before: previous, after: { ...template, legacy_source: LEGACY_SOURCE, legacy_id: id },
    }));
    for (const row of rows) await updateLink(tx, siteId, row, 'apply');
    return { ...reportHeader('apply', siteId), key, before, anomalies, applied: rows.length, rows };
  });
  return body;
}

async function readApplyReport(path, siteId) {
  const report = JSON.parse(await readFile(path, 'utf8'));
  if (report?.schemaVersion !== REPORT_VERSION || report.mode !== 'apply' || report.siteId !== siteId ||
      !Array.isArray(report.rows) || report.applied !== report.rows.length) {
    throw new Error('Expected a version 1 apply report for the requested site.');
  }
  uuid(report.key, 'Apply report key');
  return report;
}

async function runMode(db, { siteId, mode, key, driver }, applyReport) {
  if (mode === 'apply') return apply(db, { siteId, key, driver });
  if (mode === 'rollback') {
    return db.transaction(async tx => {
      await lockSite(tx, siteId, driver);
      const saved = await replayIdempotentResponse(tx, applyRequest(siteId, applyReport.key));
      if (!isDeepStrictEqual(saved?.body, applyReport)) {
        throw new Error('The apply report does not match a report recorded in this database.');
      }
      const rows = saved.body.rows.map(({ id, before, after }) => ({ id, before: after, after: before }));
      for (const row of rows) await updateLink(tx, siteId, row, 'rollback');
      return { ...reportHeader(mode, siteId), restored: rows.length, rows };
    });
  }

  const { before, anomalies, inventory, linkable } = await scanSite(db, siteId);
  const report = { ...reportHeader(mode, siteId), before, anomalies };
  if (mode === 'inventory') return { ...report, rows: inventory };
  return { ...report, proposed: linkable.map(({ id, template }) => ({ id, classification: 'linkable', ...template })) };
}

function summary({ mode, siteId, before, anomalies, applied, restored }) {
  if (mode === 'rollback') return `${mode} site=${siteId} restored=${restored}`;
  const changed = applied === undefined ? '' : ` applied=${applied}`;
  return `${mode} site=${siteId} total=${before.total} linked=${before.templateLinked} unlinked=${before.unlinked}` +
    ` linkable=${before.linkable} no_template_match=${anomalies.no_template_match.count} no_items=${anomalies.no_items.count}${changed}`;
}

// Prepare a private file before any database mutation, then publish it atomically.
async function prepareReport(path) {
  const destination = join(await realpath(dirname(path)), basename(path));
  const existing = await stat(destination).catch(cause => {
    if (cause.code !== 'ENOENT') throw cause;
  });
  if (existing && !existing.isFile()) throw new Error('Report destination must be a regular file.');
  const temporary = join(dirname(destination), `.${randomUUID()}.tmp`);
  await writeFile(temporary, '', { flag: 'wx', mode: 0o600 });
  return { destination, temporary };
}

export async function main(argv = process.argv.slice(2), {
  env = process.env, open = openDatabase,
  write = line => console.log(line), error = line => console.error(line),
} = {}) {
  let options;
  try {
    options = parseOptions(argv, env);
  } catch (cause) {
    error(cause.message);
    return 2;
  }

  let db, output, status = 1;
  try {
    const applyReport = options.mode === 'rollback'
      ? await readApplyReport(options.reportPath, options.siteId)
      : undefined;
    if (options.outputPath) output = await prepareReport(options.outputPath);
    db = await open({ ...options, outputPath: output?.destination });
    const report = await runMode(db, options, applyReport);
    const json = JSON.stringify(report, null, 2);
    error(summary(report));
    write(json);
    if (output) {
      await writeFile(output.temporary, `${json}\n`);
      await rename(output.temporary, output.destination);
    }
    status = report.applied === 0 ? 1 : 0;
  } catch (cause) {
    error(cause.message);
  } finally {
    if (db) await db.close().catch(() => { error('Unable to close database.'); status = 1; });
    if (output) await rm(output.temporary, { force: true }).catch(() => {
      error('Unable to remove temporary report.');
      status = 1;
    });
  }
  return status;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  process.exitCode = await main();
}
