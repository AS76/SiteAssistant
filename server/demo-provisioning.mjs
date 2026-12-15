// One-command rebuild of the synthetic demo from an empty database.
//
// rebuildDemo() is the whole provisioning flow in one audited command: refuse a
// production or non-demo environment before touching anything, open the target
// database (creating and migrating a missing SQLite file, inspecting an
// already-migrated PostgreSQL one), prove that it holds no business data and no
// provisioning marker, insert the marker, apply the FITT fixtures and then the
// Northline fixtures in that order, and record the same-engine manifest. The
// base seed (`server/seed.mjs`) is never called, and neither is any previous
// demo: the rebuild starts from emptiness.
//
// Atomicity. The marker and both seed applies run inside one transaction. The
// seed appliers each open their own transaction, so the rebuild hands them an
// executor whose `transaction()` is a savepoint on the same connection instead
// of a second BEGIN. A failure at any point before the commit therefore leaves
// an existing database exactly as it was: unmarked, no fixture rows, no ledger.
// A newly created SQLite file is closed and removed together with its `-wal`,
// `-shm` and `-journal` siblings, so a failed command leaves no half-marked
// database behind. Steps that run after the commit (manifest file, attachment
// upload) never remove a database that is already complete and marked: an
// attachment upload without configured storage fails with STORAGE_NOT_CONFIGURED
// and the committed rows stay, which is what the demo needs.
//
// Empty precondition. A migrated database legitimately contains migration
// bookkeeping, the HSE form catalogue written by openDb and the reference
// lookups the migrations insert; PREPROVISIONED_TABLES names them. Every other
// table must be empty, the provisioning marker must be absent and the legacy
// 054 ledger (`demo_seed_records` rows written before migration 055 existed)
// must not carry entries. Rows are never adopted or registered: an occupied
// table is a refusal, not a merge. A future migration that seeds reference data
// needs its table added to that list, otherwise the rebuild fails closed.
//
// Nothing may be written before that check answers. SQLite keeps the file out of
// reach of the migrations unless it is new or empty of tables. PostgreSQL is
// only inspected: openDb's default path applies pending migrations and rewrites
// the HSE form catalogue, and a later refusal could not roll those writes back,
// so the PostgreSQL target must already carry the schema (see the H4-1b residual
// in docs/demo-seed-reconciliation.md).
//
// Manifest. After the commit the canonical manifest is built from the committed
// database and written atomically (temp file + rename). It carries the dialect,
// the seed checkout revision and the reference day, so two independent rebuilds
// of the same dialect and revision compare through one aggregate digest. The
// manifest is the evidence artifact, not a legal or retention claim.
import { execFileSync } from 'node:child_process';
import { readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import process from 'node:process';
import { closeDb, openDb } from './db.mjs';
import { SqliteStorage } from './storage/sqlite.mjs';
import { DEMO_SEED_MARKER, demoDatabaseIsSqlite, requireDemoAppEnv, requireDemoDatabase } from './demo-seed-environment.mjs';
import { demoReferenceDay } from './demo-reference-day.mjs';
import { buildManifest, canonicalJson, verifyManifest } from './demo-manifest.mjs';
import { assertAttachmentContract, declaredAttachmentObjects } from './demo-media.mjs';
import { S3Storage } from './s3.mjs';

// Tables a migrated database fills before any demo provisioning: migration
// bookkeeping, the HSE form catalogue saved by openDb with wall-clock
// timestamps, and reference lookups inserted by the migrations themselves
// (jurisdictions, role templates). Everything else must be empty.
export const PREPROVISIONED_TABLES = [
  'schema_migrations',
  'form_templates',
  'form_template_codes',
  'form_template_items',
  'jurisdictions',
  'role_templates',
];

// The marker table is checked on its own, so its row reports "already
// provisioned" instead of an anonymous occupied table.
const markerCheckedSeparately = 'demo_seed_environment';
const ignoredWhenEmpty = new Set([...PREPROVISIONED_TABLES, markerCheckedSeparately]);

// Tables a PostgreSQL target must already have before the rebuild inspects it.
// They are the schema the check itself reads and the schema the fixtures write;
// a target without them was never migrated, and the rebuild never migrates it.
export const REQUIRED_DEMO_TABLES = ['schema_migrations', 'sites', 'users', markerCheckedSeparately, 'demo_seed_records'];

// Tables summarised in the command result. They are the counts an operator and
// the regression suite compare after a rebuild.
const summaryTables = ['sites', 'users', 'site_members', 'tasks', 'diary', 'attachments', 'demo_seed_records'];

const quoteIdentifier = name => '"' + name.replaceAll('"', '""') + '"';

// A production process must never be able to provision a synthetic dataset,
// whatever its APP_ENV says. The comparison is verbatim, like the seed
// commands' own guard and the server's production checks.
function refuseProduction() {
  if (process.env.NODE_ENV === 'production') {
    throw new Error('Demo rebuild is disabled in production.');
  }
}

async function discoverTables(db, sqlite) {
  const rows = sqlite
    ? await db.all("SELECT name FROM main.sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
    : await db.all(`SELECT table_name AS name FROM information_schema.tables
        WHERE table_schema = current_schema() AND table_type = 'BASE TABLE' ORDER BY table_name`);
  return rows.map(row => row.name);
}

async function tableCount(db, table) {
  return Number((await db.get(`SELECT COUNT(*) AS count FROM ${quoteIdentifier(table)}`)).count);
}

const missingTable = error => error.code === '42P01'
  || (error.code === 'ERR_SQLITE_ERROR' && /^no such table: /.test(error.message));

async function hasRows(db, table) {
  try {
    return await tableCount(db, table) > 0;
  } catch (error) {
    if (missingTable(error)) return false;
    throw error;
  }
}

// Refuses anything but an empty, unmarked database. The check runs inside the
// provisioning transaction, so a refusal writes nothing and the rows the seeds
// add belong to the transaction that passed the check.
export async function assertEmptyDemoDatabase(db) {
  const sqlite = await demoDatabaseIsSqlite(db);
  let marker;
  try {
    marker = await db.get(`SELECT marker FROM ${markerCheckedSeparately} WHERE singleton = 1`);
  } catch (error) {
    if (!missingTable(error)) throw error;
    // A database from before migration 055 keeps its rows in the 054 ledger and
    // has no marker table: name that condition instead of a missing schema.
    if (await hasRows(db, 'demo_seed_records')) {
      throw new Error('Legacy 054 demo ledger is not empty; the rebuild starts from an empty database. '
        + 'Use a fresh database, or preserve this one and reconcile its ownership from a trusted backup first.',
      { cause: error });
    }
    throw new Error(`Missing ${markerCheckedSeparately} table. Apply the database migrations, including 055, before rebuilding the demo.`,
      { cause: error });
  }
  if (marker) {
    throw new Error('Database already carries a demo provisioning marker; the rebuild starts from an empty database.');
  }
  const occupied = [];
  for (const table of await discoverTables(db, sqlite)) {
    if (ignoredWhenEmpty.has(table)) continue;
    const count = await tableCount(db, table);
    if (count) occupied.push(`${table} (${count})`);
  }
  if (occupied.some(entry => entry.startsWith('demo_seed_records '))) {
    throw new Error('Legacy 054 demo ledger is not empty; the rebuild starts from an empty database. '
      + 'Use a fresh database, or preserve this one and reconcile its ownership from a trusted backup first.');
  }
  if (occupied.length) {
    const shown = occupied.slice(0, 5).join(', ');
    const more = occupied.length > 5 ? ` and ${occupied.length - 5} more table(s)` : '';
    throw new Error(`Database is not empty: ${shown}${more}. The rebuild starts from an empty database and never adopts existing rows.`);
  }
}

// The seed appliers own their transaction. Inside the rebuild's provisioning
// transaction their transaction() must nest as a savepoint on the same
// connection instead of opening a second one; both storage executors expose
// savepoint() for exactly that purpose.
function nestedSavepoints(executor, prefix) {
  let depth = 0;
  const scoped = {
    ...executor,
    transaction: fn => executor.savepoint(`${prefix}_${++depth}`, () => fn(scoped)),
  };
  return scoped;
}

// The seed modules resolve the reference day when they load, so the import
// happens after DEMO_REFERENCE_DAY is set and the resolved value is checked
// against the day the manifest will record. One process therefore rebuilds one
// reference day: a second call in the same process that asks for another day
// fails here instead of mixing two days into one database.
async function loadSeeds(day, { uploadOnly = false } = {}) {
  const previous = process.env.DEMO_REFERENCE_DAY;
  if (day !== null) process.env.DEMO_REFERENCE_DAY = day;
  let modules;
  try {
    modules = await Promise.all([import('./seed-demo.mjs'), import('./seed-northline.mjs')]);
  } finally {
    if (previous === undefined) delete process.env.DEMO_REFERENCE_DAY;
    else process.env.DEMO_REFERENCE_DAY = previous;
  }
  const [demo, northline] = modules;
  for (const [name, module] of [['FITT', demo], ['Northline', northline]]) {
    // Upload-only never applies FITT; its media descriptors do not depend on the
    // day, so an already-imported FITT module may carry the fallback. Northline
    // locators and bytes do depend on the day and must match.
    if (day !== null && module.REFERENCE_DAY !== day && !(uploadOnly && name === 'FITT')) {
      throw new Error(`${name} seed already resolved reference day ${module.REFERENCE_DAY} in this process, not ${day}. `
        + 'Run one rebuild per process and per reference day.');
    }
  }
  return {
    fitt: demo.apply,
    northline: northline.apply,
    prepareAttachments: northline.buildDataset,
    declaredNorthlineObjects: northline.declaredAttachmentObjects,
    materialise: northline.materialiseAttachmentObjects,
  };
}

// Upload the attachment bytes for rows that already exist. Both datasets share
// one implementation: the FITT rows are checked against the objects the
// generator declares before storage is constructed, so a missing row, duplicate
// locator or drifted fixture fails before the first object is written.
async function uploadAttachmentObjects(connection, seeds, { storage } = {}) {
  // The Northline descriptor list is populated by buildDataset(), not by the
  // module import. An upload-only retry starts in a fresh process and never
  // calls apply(), so build the descriptors here before materialising them.
  seeds.prepareAttachments();
  const attachments = await connection.all(`SELECT storage_locator, content_sha256 FROM attachments
    WHERE storage_locator LIKE 'synthetic/northline/%' OR storage_locator LIKE 'synthetic/fitt/%'`);
  const persistedSha256 = new Map(attachments.map(row => [row.storage_locator, row.content_sha256]));
  const fittRows = attachments.filter(row => row.storage_locator.startsWith('synthetic/fitt/'));
  const fittObjects = declaredAttachmentObjects();
  if (!fittRows.length) {
    throw new Error('No FITT attachment rows are present. Apply the FITT seed before uploading its media.');
  }
  assertAttachmentContract({ rows: fittRows, objects: fittObjects, label: 'FITT' });
  const northlineRows = attachments.filter(row => row.storage_locator.startsWith('synthetic/northline/'));
  const northlineObjects = seeds.declaredNorthlineObjects();
  if (northlineRows.length) {
    assertAttachmentContract({ rows: northlineRows, objects: northlineObjects, label: 'Northline' });
  }
  const objectStorage = storage ?? new S3Storage();
  const northline = await seeds.materialise({ storage: objectStorage, persistedSha256 });
  const fitt = await seeds.materialise({ storage: objectStorage, objects: fittObjects, persistedSha256 });
  return {
    created: northline.created + fitt.created,
    existing: northline.existing + fitt.existing,
    skipped: northline.skipped + fitt.skipped,
  };
}

// Same source as the manifest CLI: the seed checkout revision makes two
// manifests comparable, and a checkout is never required.
function gitHead() {
  try {
    return execFileSync('git', ['rev-parse', 'HEAD'],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() || null;
  } catch { return null; }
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

async function removeDatabaseFiles(path) {
  await rm(path, { force: true });
  for (const suffix of ['-wal', '-shm', '-journal']) await rm(`${path}${suffix}`, { force: true });
}

// One rule for the SQLite target of the rebuild and of `--verify`. An explicit
// path exists to name a file, so an empty or whitespace-only value is a mistake,
// not a request for the default. An empty DATA_DIR is a mistake too: SQLite
// would open a temporary database, report success and discard it on close, which
// is worse than any error. Only a non-empty DATA_DIR, or the documented default,
// may stand in for a missing value.
export function resolveSqlitePath(explicit) {
  if (explicit !== undefined && explicit !== null) {
    if (typeof explicit !== 'string' || !explicit.trim()) {
      throw new Error('The database path is empty. Pass a non-empty --database <path> or set DATA_DIR; '
        + 'an empty path would open a temporary database that is discarded on close.');
    }
    return explicit;
  }
  const dataDir = process.env.DATA_DIR;
  if (typeof dataDir === 'string' && dataDir.trim()) return dataDir;
  return './data/app.db';
}

// PostgreSQL is a target to inspect, never to prepare. openDb's default path
// would apply pending migrations and rewrite the HSE form catalogue before the
// empty check could refuse, and a refusal cannot roll those writes back; so the
// target is opened with migrations and schema initialisation off, its schema is
// verified, and a target that was never migrated fails here without a write.
export async function assertMigratedDemoSchema(db) {
  const present = new Set(await discoverTables(db, false));
  const missing = REQUIRED_DEMO_TABLES.filter(table => !present.has(table));
  if (missing.length) {
    throw new Error(`PostgreSQL target is missing ${missing.join(', ')}. Apply the database migrations `
      + "(server/migrations/pg, 001 to the latest) to this target before rebuilding the demo: "
      + 'the rebuild never creates or migrates the PostgreSQL schema.');
  }
}

// `open` is injected so the opening contract can be asserted without a server:
// it must never be the migrating default.
export async function openPostgresForInspection(driver, { open = openDb } = {}) {
  const connection = await open(undefined, { driver, migrate: false, initializeSchema: false });
  try {
    await assertMigratedDemoSchema(connection);
    return connection;
  } catch (error) {
    await closeDb(connection).catch(() => {});
    throw error;
  }
}

// Read-only open for `--verify`, mirroring the manifest CLI: SQLite opens the
// existing file read-only and PostgreSQL skips schema initialisation and
// migrations, so a verification can never write.
async function openReadOnly(path) {
  const driver = process.env.DB_DRIVER || 'sqlite';
  if (driver === 'sqlite') {
    const file = resolveSqlitePath(path);
    if (!(await stat(file, { throwIfNoEntry: false }))?.isFile()) {
      throw new Error(`Requires an existing SQLite database file: ${file}`);
    }
    const db = new SqliteStorage(file, { readOnly: true });
    return { db, close: () => db.close() };
  }
  const db = await openDb(undefined, { driver, migrate: false, initializeSchema: false });
  return { db, close: () => closeDb(db) };
}

// An existing file with no tables at all holds nothing to preserve: the rebuild
// may create the schema in it. A file that already has tables is never migrated
// here, because openDb's catalogue seed can rewrite rows.
async function hasNoTables(path) {
  const db = new SqliteStorage(path, { readOnly: true });
  try {
    return Number((await db.get("SELECT COUNT(*) AS count FROM main.sqlite_master WHERE type = 'table'")).count) === 0;
  } finally {
    await db.close();
  }
}

// Rebuilds the demo in an empty database. Two call shapes are supported:
// `rebuildDemo({ db })` for a caller that already holds an open connection (the
// connection stays open and the caller owns it), and `rebuildDemo({ path })`
// for the CLI, which opens, creates and migrates the database itself. `created`
// states that this invocation created the SQLite file; when it is omitted the
// absence of the file on disk is used.
export async function rebuildDemo({
  db,
  path,
  created,
  manifestPath,
  uploadAttachments = false,
  referenceDay,
} = {}) {
  refuseProduction();
  requireDemoAppEnv();
  const attached = !db;
  const driver = attached ? (process.env.DB_DRIVER || 'sqlite') : db.kind;
  if (attached && driver !== 'sqlite' && driver !== 'pg') throw new Error(`Unknown DB_DRIVER: ${driver}`);
  const day = referenceDay ?? demoReferenceDay(null);

  let connection = db;
  let sqlitePath = null;
  let createdFile = false;
  let committed = false;
  let closed = false;
  const shutdown = async () => {
    if (!attached || !connection || closed) return;
    closed = true;
    await connection.close().catch(() => {});
  };
  try {
    if (attached) {
      if (driver === 'sqlite') {
        sqlitePath = resolveSqlitePath(path);
        const exists = Boolean((await stat(sqlitePath, { throwIfNoEntry: false }))?.isFile());
        // Only a file without tables is migrated. A database that already holds
        // tables is opened without migrations: openDb's HSE catalogue seed
        // rewrites inspection rows, and a refusal must never follow a write. A
        // file without the demo schema is refused by the empty check, which asks
        // the operator to apply the migrations first.
        createdFile = !exists || created === true;
        const schemaMissing = !createdFile && await hasNoTables(sqlitePath);
        connection = createdFile || schemaMissing
          ? await openDb(sqlitePath, { driver })
          : await openDb(sqlitePath, { driver, migrate: false, initializeSchema: false });
      } else {
        // PostgreSQL is inspected, not prepared: the default openDb path applies
        // pending migrations and seeds the HSE catalogue, and those writes would
        // precede — and survive — a later refusal. The target must therefore
        // already be migrated and empty; creating or migrating a PostgreSQL
        // schema from the rebuild is the H4-1b residual documented in
        // docs/demo-seed-reconciliation.md.
        connection = await openPostgresForInspection(driver);
      }
    }

    const seeds = await loadSeeds(day);
    const counts = await connection.transaction(async tx => {
      const scoped = nestedSavepoints(tx, 'demo_rebuild');
      await assertEmptyDemoDatabase(scoped);
      await tx.run(`INSERT INTO ${markerCheckedSeparately} (singleton, marker) VALUES (1, ?)`, DEMO_SEED_MARKER);
      return {
        fitt: await seeds.fitt(scoped, { demoSandbox: true }),
        northline: await seeds.northline(scoped, {
          password: process.env.NORTHLINE_SEED_PASSWORD,
          demoSandbox: true,
        }),
      };
    });
    committed = true;
    await requireDemoDatabase(connection);

    const totals = {};
    for (const table of summaryTables) totals[table] = await tableCount(connection, table);
    totals.demo_sandbox_sites = Number((await connection.get('SELECT COUNT(*) AS count FROM sites WHERE demo_sandbox')).count);

    const seedVersion = gitHead();
    const manifest = await buildManifest(connection, { dataset: 'demo', seedVersion, referenceDay: day });
    const rows = Object.values(manifest.tables).reduce((sum, table) => sum + table.count, 0);
    const result = {
      ok: true,
      dialect: manifest.dialect,
      marker: DEMO_SEED_MARKER,
      reference_day: day,
      counts,
      totals,
      attachments: null,
      manifest_path: manifestPath ?? null,
      manifest: {
        path: manifestPath ?? null,
        dialect: manifest.dialect,
        seed_version: seedVersion,
        reference_day: day,
        aggregate_sha256: manifest.aggregate_sha256,
        tables: Object.keys(manifest.tables).length,
        rows,
      },
    };
    if (manifestPath) await writeAtomic(manifestPath, `${canonicalJson(manifest)}\n`);

    if (uploadAttachments) {
      result.attachments = await uploadAttachmentObjects(connection, seeds);
    }
    return result;
  } catch (error) {
    await shutdown();
    // A file this command created is removed with its sidecars: a failed
    // rebuild must not leave an empty or half-marked database behind. A
    // database that existed before, or that was already committed complete,
    // is left in place.
    if (attached && createdFile && !committed && sqlitePath) await removeDatabaseFiles(sqlitePath).catch(() => {});
    throw error;
  } finally {
    // A successful run closes its own connection; a failed one is already
    // closed above, and shutdown() is idempotent.
    await shutdown();
  }
}

// Upload-only operation for an already marked demo. It never seeds, resets or
// creates a database: an existing target is opened read-only, its marker is
// required, and only the attachment bytes named by existing rows are written.
// This is the retry path when a rebuild was completed without storage or an
// upload was interrupted.
export async function uploadDemoAttachments({ db, path, storage, referenceDay } = {}) {
  refuseProduction();
  requireDemoAppEnv();
  const day = referenceDay ?? process.env.DEMO_REFERENCE_DAY;
  if (typeof day !== 'string' || !day.trim()) {
    throw new Error('An upload-only retry requires DEMO_REFERENCE_DAY (YYYY-MM-DD), the reference day used to provision the demo.');
  }
  const attached = !db;
  const driver = attached ? (process.env.DB_DRIVER || 'sqlite') : db.kind;
  if (attached && driver !== 'sqlite' && driver !== 'pg') throw new Error(`Unknown DB_DRIVER: ${driver}`);

  let connection = db;
  let close = async () => {};
  try {
    if (attached) {
      if (driver === 'sqlite') {
        const file = resolveSqlitePath(path);
        if (!(await stat(file, { throwIfNoEntry: false }))?.isFile()) {
          throw new Error(`Requires an existing SQLite database file: ${file}`);
        }
        const sqlite = new SqliteStorage(file, { readOnly: true });
        connection = sqlite;
        close = () => sqlite.close();
      } else {
        connection = await openPostgresForInspection(driver);
        close = () => closeDb(connection);
      }
    }
    await requireDemoDatabase(connection, { readOnly: true });
    const seeds = await loadSeeds(day, { uploadOnly: true });
    return {
      ok: true,
      dialect: driver,
      attachments: await uploadAttachmentObjects(connection, seeds, { storage }),
    };
  } finally {
    if (attached) await close().catch(() => {});
  }
}

// Verifies an existing demo database against a recorded manifest without
// writing. The dialect is compared first, so a manifest recorded on the other
// engine fails with that single difference.
export async function verifyDemo({ db, path, manifestPath } = {}) {
  requireDemoAppEnv();
  if (typeof manifestPath !== 'string' || !manifestPath) throw new Error('Verification requires a manifest path.');
  const attached = !db;
  const opened = attached ? await openReadOnly(path) : { db, close: async () => {} };
  try {
    let expected;
    try {
      expected = JSON.parse(await readFile(manifestPath, 'utf8'));
    } catch (error) {
      throw new Error(`Cannot read the manifest at ${manifestPath}: ${error.message}`, { cause: error });
    }
    const { ok, differences } = await verifyManifest(opened.db, expected);
    return {
      ok,
      expected_aggregate_sha256: expected.aggregate_sha256 ?? null,
      expected_dialect: expected.dialect ?? null,
      differences,
    };
  } finally {
    await opened.close();
  }
}
