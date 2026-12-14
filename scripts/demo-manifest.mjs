// Canonical synthetic-demo manifest CLI.
//
//   node scripts/demo-manifest.mjs --write <path> [--dataset <name>] [--json]
//   node scripts/demo-manifest.mjs --verify <path> [--json]
//
// --write records the canonical manifest of the selected demo database and
// writes it atomically (temp file + rename). --verify rebuilds the manifest
// from the database and compares it with the file, printing a compact diff
// with table, row key and reason only; it exits 0 on a match and 1 otherwise.
// Both modes are strictly read-only: the module never writes to the database
// and never reaches the network. Row values and secrets are never printed.
//
// The database is selected like the other demo scripts: DATA_DIR for SQLite
// (default ./data/app.db, opened read-only) or DB_DRIVER=pg with DATABASE_URL.
// Both modes require APP_ENV=demo and the demo_seed_environment provisioning
// marker, exactly like the seed commands.
import { execFileSync } from 'node:child_process';
import { readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import process from 'node:process';
import { pathToFileURL } from 'node:url';
import { openDb, closeDb } from '../server/db.mjs';
import { SqliteStorage } from '../server/storage/sqlite.mjs';
import { buildManifest, canonicalJson, verifyManifest } from '../server/demo-manifest.mjs';
import { demoReferenceDay } from '../server/demo-reference-day.mjs';

const MAX_DIFF_LINES = 50;

const USAGE = `Usage: node scripts/demo-manifest.mjs (--write <path> | --verify <path>) [--dataset <name>] [--json]

--write   record the canonical manifest of the demo database to <path> (atomic write)
--verify  compare the database with the manifest at <path>; exit 0 on match, 1 on differences
--json    emit the machine report instead of the human summary

The database is selected like the other demo scripts (DATA_DIR / DB_DRIVER / DATABASE_URL).
Both modes require APP_ENV=demo and the demo_seed_environment provisioning marker.`;

function parseArgs(argv) {
  const options = { json: false, dataset: null, write: null, verify: null, help: false };
  const args = [...argv];
  while (args.length) {
    const arg = args.shift();
    if (arg === '--json') options.json = true;
    else if (arg === '--dataset') {
      const value = args.shift();
      if (!value) throw new Error('--dataset requires a value.');
      options.dataset = value;
    } else if (arg === '--write' || arg === '--verify') {
      const value = args.shift();
      if (!value) throw new Error(`${arg} requires a path.`);
      if (options.write || options.verify) throw new Error('Use exactly one of --write or --verify.');
      options[arg.slice(2)] = value;
    } else if (arg === '--help' || arg === '-h') options.help = true;
    else throw new Error(`Unknown argument: ${arg}`);
  }
  return options;
}

// The seed checkout revision travels in the manifest so two manifests from the
// same dataset revision are comparable. Missing git is not an error: a
// self-hosted copy outside a checkout simply records null.
function gitHead() {
  try {
    return execFileSync('git', ['rev-parse', 'HEAD'],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() || null;
  } catch { return null; }
}

// Read-only open, mirroring the classify path of the seed CLIs: SQLite opens
// the existing file read-only; PostgreSQL skips schema initialisation and
// migrations so the manifest run can never write to the database.
async function openReadOnly() {
  const driver = process.env.DB_DRIVER || 'sqlite';
  if (driver === 'sqlite') {
    const path = process.env.DATA_DIR || './data/app.db';
    if (!(await stat(path, { throwIfNoEntry: false }))?.isFile()) {
      throw new Error(`Requires an existing SQLite database file (DATA_DIR): ${path}`);
    }
    const db = new SqliteStorage(path, { readOnly: true });
    return { db, close: () => db.close() };
  }
  const db = await openDb(undefined, { driver, migrate: false, initializeSchema: false });
  return { db, close: () => closeDb(db) };
}

async function writeAtomic(path, content) {
  const temporary = `${path}.tmp-${process.pid}`;
  try {
    await writeFile(temporary, content);
    await rename(temporary, path);
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => {});
    throw error;
  }
}

function formatDifference({ table, key, reason, expected, actual }) {
  const where = table ? (key !== undefined ? `${table} ${key}` : table) : '(manifest)';
  const details = [];
  if (expected !== undefined) details.push(`expected ${expected}`);
  if (actual !== undefined) details.push(`actual ${actual}`);
  return `DIFF ${where} ${reason}${details.length ? ` (${details.join(', ')})` : ''}`;
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) { console.log(USAGE); return; }
  if (!options.write && !options.verify) { console.error(USAGE); process.exitCode = 2; return; }
  const dataset = options.dataset ?? 'demo';
  const seedVersion = gitHead();
  const referenceDay = demoReferenceDay(null);
  const { db, close } = await openReadOnly();
  try {
    if (options.write) {
      const manifest = await buildManifest(db, { dataset, seedVersion, referenceDay });
      await writeAtomic(options.write, `${canonicalJson(manifest)}\n`);
      const rows = Object.values(manifest.tables).reduce((sum, table) => sum + table.count, 0);
      if (options.json) {
        console.log(JSON.stringify({
          ok: true, path: options.write, format_version: manifest.format_version, dataset,
          seed_version: seedVersion, reference_day: referenceDay,
          aggregate_sha256: manifest.aggregate_sha256,
          tables: Object.keys(manifest.tables).length, rows,
        }));
      } else {
        console.log(`Manifest written to ${options.write}: ${Object.keys(manifest.tables).length} tables, `
          + `${rows} rows, aggregate ${manifest.aggregate_sha256}.`);
      }
    } else {
      const expected = JSON.parse(await readFile(options.verify, 'utf8'));
      const { ok, differences } = await verifyManifest(db, expected);
      if (options.json) {
        console.log(JSON.stringify({
          ok, expected_aggregate_sha256: expected.aggregate_sha256 ?? null, differences,
        }));
      } else if (ok) {
        console.log(`OK: database matches ${options.verify} (aggregate ${expected.aggregate_sha256}).`);
      } else {
        for (const difference of differences.slice(0, MAX_DIFF_LINES)) console.log(formatDifference(difference));
        if (differences.length > MAX_DIFF_LINES) {
          console.log(`... and ${differences.length - MAX_DIFF_LINES} more difference(s).`);
        }
        console.log(`Verification failed: ${differences.length} difference(s).`);
      }
      process.exitCode = ok ? 0 : 1;
    }
  } finally {
    await close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => {
    console.error(`demo-manifest: ${error.message}`);
    process.exitCode = process.exitCode || 1;
  });
}
