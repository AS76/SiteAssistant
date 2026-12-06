import { readdir, readFile } from 'node:fs/promises';
import { isDemoSandbox, migrateDemoSandbox } from '../demo-sandbox.mjs';
import { calendarDateFormatter, calendarDayAge } from '../operational-day.mjs';

// Also usable for a manual replay, independently of schema_migrations.
// SQLite has no ADD COLUMN IF NOT EXISTS; keep its 004 SQL additive only.
export async function applyMigration(tx, file, { driver, demoSandbox = isDemoSandbox() }) {
  if (!['sqlite', 'pg'].includes(driver) || !/^\d{3}_[a-z_]+\.sql$/.test(file)) {
    throw new Error('Invalid migration selection.');
  }
  const sql = await readFile(new URL(`./${driver}/${file}`, import.meta.url), 'utf8');
  if (file === '045_diary_versions.sql') {
    await tx.exec(sql);
    // SQLite has no IANA zone conversion. Use the same calendar rule as POST
    // in both engines and the time zone stored when the entry was created.
    const formatters = new Map();
    for (const row of await tx.all('SELECT id, CAST(operational_date AS TEXT) AS event_day, created_at, time_zone FROM diary')) {
      // Older SQLite rows may have text without a time-zone offset.
      if (typeof row.created_at === 'string' && !/(?:Z|[+-]\d{2}:?\d{2})$/i.test(row.created_at)) continue;
      if (!Number.isFinite(new Date(row.created_at).getTime())) continue;
      if (!formatters.has(row.time_zone)) {
        try {
          formatters.set(row.time_zone, calendarDateFormatter(row.time_zone));
        } catch (error) {
          if (!(error instanceof RangeError)) throw error;
          formatters.set(row.time_zone, null);
        }
      }
      const localDate = formatters.get(row.time_zone);
      if (localDate && calendarDayAge(row.event_day, localDate(row.created_at)) > 7) {
        await tx.run('UPDATE diary SET recorded_late = TRUE WHERE id = ?', row.id);
      }
    }
    return;
  }
  if (file === '051_demo_user.sql') {
    await tx.exec(sql);
    if (demoSandbox) await migrateDemoSandbox(tx);
    return;
  }
  if (driver === 'sqlite' && file === '054_demo_seed_records.sql') {
    const existing = await tx.get("SELECT type FROM main.sqlite_schema WHERE name = 'demo_seed_records' COLLATE NOCASE AND type IN ('table', 'view', 'index')");
    if (!existing) await tx.exec(sql);
    const table = await tx.get("SELECT type FROM pragma_table_list('demo_seed_records') WHERE schema = 'main'");
    const columns = await tx.all("PRAGMA main.table_xinfo('demo_seed_records')");
    const expected = ['table_name', 'record_id'];
    if (table?.type !== 'table' || columns.length !== expected.length ||
        !columns.every((column, index) => column.name === expected[index] &&
          column.type.toUpperCase() === 'TEXT' && column.notnull === 1 &&
          column.pk === index + 1 && column.hidden === 0)) {
      throw new Error('Migration 054: incompatible demo_seed_records schema; expected two NOT NULL TEXT columns and PRIMARY KEY (table_name, record_id)');
    }
    return;
  }
  if (driver !== 'sqlite' || file !== '004_physical_types.sql') return await tx.exec(sql);
  for (const statement of sql.split(';').filter(part => part.trim())) {
    const match = /^\s*ALTER TABLE (\w+) ADD COLUMN (\w+)\s/i.exec(statement);
    if (!match) throw new Error('Expected an additive SQLite 004 statement.');
    const [, table, column] = match;
    const columns = await tx.all(`PRAGMA table_info(${table})`);
    if (!columns.some(existing => existing.name === column)) await tx.exec(statement);
  }
}

// Reads the current enforcement state back when the adapter can answer a query.
// A PRAGMA issued inside an open transaction is silently ignored, so the state is
// never assumed: when the adapter exposes no read path (the migration observer
// used by the tests wraps only exec and transaction) the check is skipped rather
// than claimed. Returns null when it cannot be read.
async function sqliteForeignKeys(db) {
  const read = typeof db.all === 'function' ? () => db.all('PRAGMA foreign_keys')
    : typeof db.get === 'function' ? async () => [await db.get('PRAGMA foreign_keys')]
      : null;
  if (!read) return null;
  const rows = await read();
  const row = Array.isArray(rows) ? rows[0] : rows;
  const value = row && typeof row === 'object' ? Object.values(row)[0] : row;
  return Number(value) === 1;
}

export async function migrate(db, { driver, demoSandbox = isDemoSandbox() }) {
  if (!['sqlite', 'pg'].includes(driver)) throw new Error(`Unknown DB_DRIVER: ${driver}`);
  const directory = new URL(`./${driver}/`, import.meta.url);
  const files = (await readdir(directory)).filter(name => /^\d{3}_.+\.sql$/.test(name)).sort();
  await db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
    version TEXT PRIMARY KEY,
    applied_at TEXT NOT NULL
  );`);
  let applied = 0;
  for (const file of files) {
    const version = file.slice(0, 3);
    // SQLite cannot turn foreign keys off while a transaction is open, so a
    // migration that rebuilds a table other tables point at declares the need
    // with a marker in its own file. Enforcement is off only around that one
    // transaction and is restored even if the migration throws; the pragma is
    // read back because it is silently ignored when a transaction is open.
    const rebuildWithForeignKeysOff = driver === 'sqlite' &&
      /^--\s*migrate:foreign-keys-off\b/m.test(
        await readFile(new URL(`./${driver}/${file}`, import.meta.url), 'utf8'));
    if (rebuildWithForeignKeysOff) {
      await db.exec('PRAGMA foreign_keys = OFF');
      if (await sqliteForeignKeys(db) === true) throw new Error(`Migration ${file}: foreign key enforcement could not be disabled.`);
    }
    let changed;
    try {
      changed = await db.transaction(async tx => {
        if (await tx.get('SELECT version FROM schema_migrations WHERE version = ?', version)) return;
        await applyMigration(tx, file, { driver, demoSandbox });
        await tx.run('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)',
          version, new Date().toISOString());
        return true;
      });
    } finally {
      if (rebuildWithForeignKeysOff) {
        await db.exec('PRAGMA foreign_keys = ON');
        if (await sqliteForeignKeys(db) === false) throw new Error(`Migration ${file}: foreign key enforcement could not be restored.`);
      }
    }
    if (changed) applied++;
  }
  return applied;
}
