// Canonical manifest for the synthetic demo dataset.
//
// buildManifest(db, options) reads a provisioned demo database and produces a
// deterministic JSON document: one entry per covered table with a row count,
// an ordered list of `{ key, sha256 }` row fingerprints and a table digest,
// plus a single aggregate digest over the canonical metadata and every digest.
// verifyManifest(db, expected) rebuilds the manifest from the database and
// compares it, returning `{ ok, differences }` without ever exposing row
// values. The module performs reads only: no writes, no network.
//
// Scope. Tables are discovered from the live schema (sqlite_master + PRAGMA
// table_info on SQLite, information_schema on PostgreSQL for the configured
// schema) and every table participates except the exclusion list below.
// EXCLUDED_TABLES carries environment bookkeeping, runtime state and the
// wall-clock-seeded HSE form catalogue: those contents are not part of the
// reproducible synthetic dataset. EXCLUDED_COLUMNS names the one column that
// must never be hashed: `password_hash` holds a salted scrypt value that the
// seed derives from a random salt on every build, so it can never be
// canonical, and it is a secret that belongs nowhere near a manifest. A table
// the schema does not contain, a row nobody seeded, or a changed value in a
// covered table all change a digest, so verification fails on scope or
// completeness violations as well as on tampering.
//
// Canonicalisation. canonicalScalar() normalises each value so the two
// dialects and the same logical value in different encodings hash alike:
// booleans to 0/1, numbers to canonical decimal strings, timestamps to ISO
// UTC (`YYYY-MM-DDTHH:mm:ss.sssZ`), JSON-encoded objects and arrays to
// stable-key JSON, null unchanged. canonicalJson() serialises the normalised
// value with sorted object keys and no whitespace, so equal content always
// produces identical bytes.
import { createHash } from 'node:crypto';
import { demoDatabaseIsSqlite, requireDemoDatabase } from './demo-seed-environment.mjs';

export const FORMAT_VERSION = 1;

// Environment bookkeeping, runtime state and platform/bootstrap tables that
// are never part of the reproducible synthetic dataset. Everything else in
// the configured schema is covered.
export const EXCLUDED_TABLES = [
  'schema_migrations', // migration bookkeeping: applied per environment, not dataset content
  'sessions', // runtime login state
  'auth_events', // runtime authentication and security log
  'form_templates', // HSE form catalogue, seeded by openDb with wall-clock timestamps
  'form_template_codes', // HSE form catalogue code table, wall-clock
  'form_template_items', // HSE form catalogue item table, wall-clock
  'demo_seed_environment', // provisioning marker: enforced separately by requireDemoDatabase
];

// Columns never hashed. `password_hash` carries a salt that the seed draws at
// random on every build: no two builds can agree on it, and hashing it into a
// manifest would turn an unusable secret into a second one.
export const EXCLUDED_COLUMNS = ['password_hash'];

const sha256 = value => createHash('sha256').update(value).digest('hex');

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
const NUMERIC_STRING = /^-?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;
// A timestamp carries a date and a time; a date alone (YYYY-MM-DD) is left as
// it is. Offsets and the space separator are accepted and normalised to UTC.
const TIMESTAMP_STRING = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:?\d{2})?$/;

// Canonical decimal string for a number, whatever representation the driver
// returned: 1.5, "1.50" and "1.5e0" all become "1.5". Values beyond the safe
// integer range keep their source representation instead of rounding.
function canonicalNumberString(source) {
  const number = typeof source === 'number' ? source : Number(source);
  if (!Number.isFinite(number)) return String(source);
  if (Math.abs(number) >= Number.MAX_SAFE_INTEGER) {
    return typeof source === 'number' ? String(source) : source;
  }
  if (Number.isInteger(number)) return String(number);
  return number.toString();
}

function canonicalString(value) {
  if (TIMESTAMP_STRING.test(value)) {
    const parsed = new Date(value.includes('T') ? value : value.replace(' ', 'T'));
    if (!Number.isNaN(parsed.getTime())) return parsed.toISOString();
  }
  if (NUMERIC_STRING.test(value)) return canonicalNumberString(value);
  // JSON-encoded composite values (arrays, objects, quoted scalars) stored as
  // text normalise to the same form their parsed counterparts have on the
  // other dialect. A string that does not parse stays untouched.
  if (value.startsWith('{') || value.startsWith('[') || value.startsWith('"')) {
    try {
      return canonicalScalar(JSON.parse(value));
    } catch { /* not JSON: keep the raw string */ }
  }
  return value;
}

export function canonicalScalar(value) {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'boolean') return value ? 1 : 0;
  if (typeof value === 'bigint') return value.toString();
  if (typeof value === 'number') return canonicalNumberString(value);
  if (typeof value === 'string') return canonicalString(value);
  if (Array.isArray(value)) return value.map(canonicalScalar);
  if (typeof value === 'object') {
    const object = {};
    for (const key of Object.keys(value).sort()) object[key] = canonicalScalar(value[key]);
    return object;
  }
  return String(value);
}

function serialize(value) {
  if (value === null) return 'null';
  if (Array.isArray(value)) return `[${value.map(serialize).join(',')}]`;
  if (typeof value === 'object') {
    return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${serialize(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

// Deterministic serialization: normalises the value, sorts object keys and
// emits no whitespace. Equal logical content always yields identical bytes.
export function canonicalJson(value) {
  return serialize(canonicalScalar(value));
}

function assertReferenceDay(value) {
  if (typeof value !== 'string' || !ISO_DAY.test(value)) {
    throw new Error('The manifest reference day must be a real ISO calendar day (YYYY-MM-DD).');
  }
  const parsed = new Date(`${value}T00:00:00.000Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) {
    throw new Error('The manifest reference day must be a real ISO calendar day (YYYY-MM-DD).');
  }
}

const quoteIdentifier = name => `"${name.replaceAll('"', '""')}"`;

async function discoverTables(db, sqlite) {
  const rows = sqlite
    ? await db.all("SELECT name FROM main.sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
    : await db.all(`SELECT table_name AS name FROM information_schema.tables
        WHERE table_schema = current_schema() AND table_type = 'BASE TABLE' ORDER BY table_name`);
  return rows.map(row => row.name).filter(name => !EXCLUDED_TABLES.includes(name));
}

async function tableSchema(db, sqlite, table) {
  if (sqlite) {
    const info = await db.all(`PRAGMA table_info(${quoteIdentifier(table)})`);
    const keyColumns = info.filter(column => column.pk > 0).sort((a, b) => a.pk - b.pk).map(column => column.name);
    return { columns: info.map(column => column.name), keyColumns };
  }
  const columns = (await db.all(`SELECT column_name FROM information_schema.columns
      WHERE table_schema = current_schema() AND table_name = ? ORDER BY ordinal_position`, table))
    .map(column => column.column_name);
  const keyColumns = (await db.all(`SELECT kcu.column_name FROM information_schema.table_constraints AS tc
      JOIN information_schema.key_column_usage AS kcu
        ON kcu.constraint_name = tc.constraint_name AND kcu.table_schema = tc.table_schema
      WHERE tc.constraint_type = 'PRIMARY KEY' AND tc.table_schema = current_schema() AND tc.table_name = ?
      ORDER BY kcu.ordinal_position`, table))
    .map(column => column.column_name);
  return { columns, keyColumns };
}

export async function buildManifest(db, { dataset = 'demo', seedVersion = null, referenceDay = null } = {}) {
  await requireDemoDatabase(db, { readOnly: true });
  if (typeof dataset !== 'string' || !dataset.trim()) throw new Error('The manifest dataset must be a non-empty string.');
  if (seedVersion !== null && seedVersion !== undefined && typeof seedVersion !== 'string') {
    throw new Error('The manifest seed version must be a string or null.');
  }
  if (referenceDay !== null && referenceDay !== undefined) assertReferenceDay(referenceDay);

  const sqlite = await demoDatabaseIsSqlite(db);
  const tables = {};
  for (const table of await discoverTables(db, sqlite)) {
    const { columns, keyColumns } = await tableSchema(db, sqlite, table);
    const hashed = columns.filter(column => !EXCLUDED_COLUMNS.includes(column));
    if (keyColumns.some(column => EXCLUDED_COLUMNS.includes(column))) {
      throw new Error(`Excluded column participates in the primary key of ${table}: refusing to cover it.`);
    }
    const rows = await db.all(`SELECT ${hashed.map(quoteIdentifier).join(', ')} FROM ${quoteIdentifier(table)}`);
    const entries = rows.map(row => {
      const canonical = {};
      for (const column of hashed) canonical[column] = canonicalScalar(row[column]);
      const json = serialize(canonical);
      // Primary key values form the row key; a table without one falls back to
      // its own digest, which is a stable canonical order and a unique key per
      // content. Duplicate rows collapse to one key with one digest: their
      // multiplicity is still guarded by `count`.
      const key = keyColumns.length ? canonicalJson(keyColumns.map(column => row[column])) : sha256(json);
      return { key, sha256: sha256(json) };
    });
    entries.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
    tables[table] = { count: entries.length, sha256: sha256(canonicalJson(entries)), rows: entries };
  }
  const aggregate_sha256 = sha256(canonicalJson({
    format_version: FORMAT_VERSION,
    dataset,
    seed_version: seedVersion ?? null,
    reference_day: referenceDay ?? null,
    tables: Object.keys(tables).map(name => ({
      name,
      count: tables[name].count,
      sha256: tables[name].sha256,
      rows: tables[name].rows,
    })),
  }));
  return {
    format_version: FORMAT_VERSION,
    dataset,
    seed_version: seedVersion ?? null,
    reference_day: referenceDay ?? null,
    tables,
    aggregate_sha256,
  };
}

// A row key maps to the digest of the row it names. Keys are unique per
// covered table; the map form keeps the comparison linear. Both sides are
// normalised with canonicalJson first: in the manifest file a key is a JSON
// array, in memory it is the serialised string, and both canonicalise to the
// same text.
function rowMap(rows = []) {
  const map = new Map();
  for (const row of rows) map.set(canonicalJson(row.key), row);
  return map;
}

export async function verifyManifest(db, expected) {
  await requireDemoDatabase(db, { readOnly: true });
  // The manifest file is canonical JSON: numbers travel as canonical strings.
  if (!expected || String(expected.format_version) !== String(FORMAT_VERSION)) {
    throw new Error(`Unsupported manifest format version: ${expected?.format_version ?? 'missing'}.`);
  }
  const actual = await buildManifest(db, {
    dataset: expected.dataset ?? 'demo',
    seedVersion: expected.seed_version ?? null,
    referenceDay: expected.reference_day ?? null,
  });
  const differences = [];
  const names = [...new Set([...Object.keys(expected.tables ?? {}), ...Object.keys(actual.tables)])].sort();
  for (const table of names) {
    const want = expected.tables?.[table];
    const have = actual.tables[table];
    if (!want) { differences.push({ table, reason: 'extra-table', actual: have.count }); continue; }
    if (!have) { differences.push({ table, reason: 'missing-table', expected: want.count }); continue; }
    if (canonicalJson(want.count) !== canonicalJson(have.count)) {
      differences.push({ table, reason: 'count', expected: want.count, actual: have.count });
    }
    if (canonicalJson(want.sha256) === canonicalJson(have.sha256)) continue;
    const expectedRows = rowMap(Array.isArray(want.rows) ? want.rows : []);
    const actualRows = rowMap(have.rows);
    const keys = [...new Set([...expectedRows.keys(), ...actualRows.keys()])].sort();
    for (const key of keys) {
      const expectedRow = expectedRows.get(key);
      const actualRow = actualRows.get(key);
      if (expectedRow && actualRow) {
        if (expectedRow.sha256 !== actualRow.sha256) {
          differences.push({ table, key, reason: 'row-hash', expected: expectedRow.sha256, actual: actualRow.sha256 });
        }
      } else if (expectedRow) {
        differences.push({ table, key, reason: 'missing-row', expected: expectedRow.sha256 });
      } else {
        differences.push({ table, key, reason: 'extra-row', actual: actualRow.sha256 });
      }
    }
  }
  if (differences.length === 0 && typeof expected.aggregate_sha256 === 'string'
      && expected.aggregate_sha256 !== actual.aggregate_sha256) {
    differences.push({ reason: 'aggregate', expected: expected.aggregate_sha256, actual: actual.aggregate_sha256 });
  }
  return { ok: differences.length === 0, differences };
}
