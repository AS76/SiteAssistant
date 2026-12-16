// Read-only data-subject report CLI over the reusable server/subject-report.mjs
// module. Inspects the configured database without migrating or seeding it,
// exactly like the erasure dry run: no table is ever written.
import { pathToFileURL } from 'node:url';
import { closeDb, openDb } from '../server/db.mjs';
import { RepositoryError } from '../server/repository.mjs';
import { SqliteStorage } from '../server/storage/index.mjs';
import { buildSubjectReport, parseSubjectReportArgs } from '../server/subject-report.mjs';

function printHuman(report) {
  console.log('Subject report (read-only, counts only)');
  console.log(`Subject: ${report.subject.kind} ${report.subject.id}`);
  if (report.subject.site) console.log(`Site: ${report.subject.site.id}`);
  console.log(`Tables with rows: ${report.tables.length}`);
  for (const table of report.tables) {
    const classes = table.dataClass ? ` [${table.dataClass}, ${table.erasureMode}]` : '';
    const hints = table.hints.length ? ` hints: ${table.hints.join(', ')}` : '';
    console.log(`  ${table.table} (${table.relation}, ${table.column}): ${table.count}${classes}${hints}`);
  }
  if (report.attachments) console.log(`Attachments: ${report.attachments.rows} (locators omitted)`);
  if (report.audit) console.log(`Audit actor matches: ${report.audit.actorMatches}`);
  if (report.authEvents) {
    console.log(`Authentication events: total ${report.authEvents.total}, within window ${report.authEvents.withinWindow}, purge-eligible ${report.authEvents.purgeEligible} (${report.authEvents.windowDays} days)`);
  }
  if (report.links) {
    console.log(`Links: ${Object.entries(report.links).map(([key, value]) => `${key} ${value}`).join(', ')}`);
  }
  console.log(`Note: ${report.note}`);
}

async function openReadOnlyDb() {
  const driver = process.env.DB_DRIVER || 'sqlite';
  if (driver === 'sqlite') {
    // SqliteStorage opens the existing file with readOnly: true, so a missing
    // DATA_DIR is refused instead of creating a new database file.
    return new SqliteStorage(process.env.DATA_DIR || './data/app.db', { readOnly: true });
  }
  // Inspection only: no migrations, catalogue seed or CREATE SCHEMA.
  return openDb(undefined, { driver, migrate: false, initializeSchema: false });
}

async function main(argv) {
  const options = parseSubjectReportArgs(argv);
  const db = await openReadOnlyDb();
  try {
    const report = await buildSubjectReport(db, options);
    if (options.json) console.log(JSON.stringify(report));
    else printHuman(report);
    return report;
  } finally {
    if (db.isOpen) await closeDb(db);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    await main(process.argv.slice(2));
  } catch (error) {
    // Fixed messages only: never echo the supplied email, id, employee number,
    // site code or driver details.
    console.error(error instanceof RepositoryError ? error.message : 'Subject report failed.');
    process.exitCode = 1;
  }
}
