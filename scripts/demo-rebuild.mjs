// Rebuild the synthetic demo from an empty database.
//
//   node scripts/demo-rebuild.mjs [--database <sqlite-path>] [--manifest <path>]
//                                 [--upload-attachments] [--json]
//   node scripts/demo-rebuild.mjs --upload-attachments-only [--database <sqlite-path>] [--json]
//   node scripts/demo-rebuild.mjs --verify <manifest> [--database <sqlite-path>] [--json]
//
// The rebuild refuses production and a non-demo environment before any write,
// requires an empty database (no site, no user, no audit row, no marker and no
// legacy 054 ledger), inserts the provisioning marker, applies the FITT
// fixtures and then the Northline fixtures, and records the canonical manifest.
// The marker and both applies run in one transaction, so a failure leaves an
// existing database unchanged and removes a SQLite file the command created.
//
// --verify checks an existing database against a recorded manifest without
// writing; the recorded dialect is compared first, so a manifest from the other
// engine fails with that one difference. The database is selected like the other
// demo scripts: DATA_DIR for SQLite (or --database) and DB_DRIVER=pg with
// DATABASE_URL for PostgreSQL. A SQLite path is never empty: --database must name
// a file, DATA_DIR is used only when it is non-empty, and the fallback is
// ./data/app.db. PostgreSQL is inspected without migrations, so it must already
// be migrated and empty (H4-1b residual).
import process from 'node:process';
import { pathToFileURL } from 'node:url';
import { rebuildDemo, uploadDemoAttachments, verifyDemo } from '../server/demo-provisioning.mjs';

const MAX_DIFF_LINES = 50;

const USAGE = `Usage: node scripts/demo-rebuild.mjs [--database <sqlite-path>] [--manifest <path>]
                                  [--upload-attachments] [--json]
       node scripts/demo-rebuild.mjs --upload-attachments-only [--database <sqlite-path>] [--json]
       node scripts/demo-rebuild.mjs --verify <manifest> [--database <sqlite-path>] [--json]

Rebuilds the synthetic demo (FITT, then Northline) in an empty database.

--database             SQLite file to create or use (default: DATA_DIR when non-empty, else ./data/app.db)
--manifest              write the canonical manifest to <path> after the apply
--upload-attachments    upload the seeded attachment bytes to the configured S3 storage
--upload-attachments-only
                       upload attachment bytes for an existing marked demo, without rebuilding it
--verify <manifest>     verify an existing database against a recorded manifest, without writing
--json                  emit the machine report instead of the human summary

The rebuild requires APP_ENV=demo and refuses NODE_ENV=production. The database must be
empty and the migrations must be present (a missing SQLite file is created and migrated).
An empty --database or DATA_DIR is refused: a temporary database is never a target.
PostgreSQL is inspected, never migrated: it must already be migrated and empty.
Set DEMO_REFERENCE_DAY to pin one reference day for both generators and the manifest.`;

function parseArgs(argv) {
  const options = {
    json: false, database: null, manifest: null, uploadAttachments: false,
    uploadAttachmentsOnly: false, verify: null, help: false,
  };
  const args = [...argv];
  while (args.length) {
    const arg = args.shift();
    if (arg === '--json') options.json = true;
    else if (arg === '--upload-attachments') options.uploadAttachments = true;
    else if (arg === '--upload-attachments-only') options.uploadAttachmentsOnly = true;
    else if (arg === '--database' || arg === '--manifest' || arg === '--verify') {
      const value = args.shift();
      if (!value) throw new Error(`${arg} requires a non-empty value.`);
      const key = arg === '--database' ? 'database' : arg === '--manifest' ? 'manifest' : 'verify';
      if (options[key]) throw new Error(`${arg} was given more than once.`);
      options[key] = value;
    } else if (arg === '--help' || arg === '-h') options.help = true;
    else throw new Error(`Unknown argument: ${arg}`);
  }
  if (options.verify && options.uploadAttachments) throw new Error('--verify cannot be combined with --upload-attachments.');
  if (options.verify && options.uploadAttachmentsOnly) throw new Error('--verify cannot be combined with --upload-attachments-only.');
  if (options.manifest && options.uploadAttachmentsOnly) throw new Error('--manifest cannot be combined with --upload-attachments-only.');
  if (options.uploadAttachments && options.uploadAttachmentsOnly) {
    throw new Error('--upload-attachments-only is the retry mode; do not combine it with --upload-attachments.');
  }
  if (options.verify && options.manifest) throw new Error('--verify cannot be combined with --manifest.');
  return options;
}

// The SQLite file can be named explicitly, but the engine comes from DB_DRIVER:
// a PostgreSQL target is selected by DATABASE_URL, never by a file path.
function databasePath(options) {
  const driver = process.env.DB_DRIVER || 'sqlite';
  if (options.database && driver !== 'sqlite') {
    throw new Error('--database selects a SQLite file; with DB_DRIVER=pg use DATABASE_URL.');
  }
  return options.database ?? undefined;
}

function formatDifference({ table, key, reason, expected, actual }) {
  const where = table ? (key !== undefined ? `${table} ${key}` : table) : '(manifest)';
  const details = [];
  if (expected !== undefined) details.push(`expected ${expected}`);
  if (actual !== undefined) details.push(`actual ${actual}`);
  return `DIFF ${where} ${reason}${details.length ? ` (${details.join(', ')})` : ''}`;
}

// ObjectStorageError carries its code in `code` and a generic message, so the
// operator sees STORAGE_NOT_CONFIGURED rather than only "operation failed".
function describeError(error) {
  const code = typeof error?.code === 'string' && /^[A-Z][A-Z0-9_]*$/.test(error.code) ? `${error.code}: ` : '';
  return `demo-rebuild: ${code}${error?.message ?? error}`;
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) { console.log(USAGE); return; }
  if (options.verify) {
    const report = await verifyDemo({ path: options.database ?? undefined, manifestPath: options.verify });
    if (options.json) {
      console.log(JSON.stringify(report));
    } else if (report.ok) {
      console.log(`OK: database matches ${options.verify} (aggregate ${report.expected_aggregate_sha256}).`);
    } else {
      for (const difference of report.differences.slice(0, MAX_DIFF_LINES)) console.log(formatDifference(difference));
      if (report.differences.length > MAX_DIFF_LINES) {
        console.log(`... and ${report.differences.length - MAX_DIFF_LINES} more difference(s).`);
      }
      console.log(`Verification failed: ${report.differences.length} difference(s).`);
    }
    process.exitCode = report.ok ? 0 : 1;
    return;
  }
  if (options.uploadAttachmentsOnly) {
    const result = await uploadDemoAttachments({ path: databasePath(options) });
    if (options.json) {
      console.log(JSON.stringify(result));
    } else {
      console.log(`Attachments uploaded on ${result.dialect}: ${result.attachments.created} created, `
        + `${result.attachments.existing} already present, ${result.attachments.skipped} without a row.`);
    }
    return;
  }
  const report = await rebuildDemo({
    path: databasePath(options),
    manifestPath: options.manifest ?? undefined,
    uploadAttachments: options.uploadAttachments,
  });
  if (options.json) {
    console.log(JSON.stringify(report));
    return;
  }
  const { totals, manifest } = report;
  console.log(`Demo rebuilt on ${report.dialect} at reference day ${report.reference_day ?? '(each generator default)'}: `
    + `${totals.sites} site(s), ${totals.users} user(s), ${totals.attachments} attachment row(s), `
    + `${totals.demo_seed_records} ledger row(s).`);
  if (report.manifest_path) {
    console.log(`Manifest written to ${report.manifest_path}: ${manifest.tables} tables, `
      + `${manifest.rows} rows, aggregate ${manifest.aggregate_sha256}.`);
  } else {
    console.log(`Manifest built but not written (aggregate ${manifest.aggregate_sha256}); pass --manifest <path> to record it.`);
  }
  if (report.attachments) {
    console.log(`Attachments uploaded: ${report.attachments.created} created, `
      + `${report.attachments.existing} already present, ${report.attachments.skipped} without a row.`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => {
    console.error(describeError(error));
    process.exitCode = process.exitCode || 1;
  });
}
