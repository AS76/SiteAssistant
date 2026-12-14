// Canonical manifest for the synthetic demo dataset.
//
// buildManifest(db, options) reads a provisioned demo database and produces a
// deterministic JSON document: one entry per covered table with a row count,
// an ordered list of `{ key, sha256 }` row fingerprints and a table digest,
// plus a single aggregate digest over the canonical metadata and every digest.
// verifyManifest(db, expected) rebuilds the manifest from the database and
// compares it, returning `{ ok, differences }` without ever exposing row
// values. Every covered-table read happens inside one read transaction, so
// the manifest is a single consistent snapshot: a commit that lands while it
// is being built can never mix pre- and post-commit rows into it. The module
// performs reads only: no writes, no network.
//
// Contract. The manifest is a same-engine reproducibility and completeness
// gate: two independent rebuilds on the same dialect and seed version must
// produce one identical aggregate_sha256. The recorded dialect is compared
// first in verification, so a manifest built on the other engine — or a
// legacy manifest without a dialect — fails with a single `dialect`
// difference and is never reported as a content mismatch. Cross-engine
// agreement is useful evidence, not a hash contract: the canonicalisations
// below keep the two engines close for many columns, but JSON columns and
// time-only values hash their dialect-native stored text, and any remaining
// cross-engine difference is documented best-effort, never a gate failure.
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
// Canonicalisation. canonicalScalar() normalises each value so the same
// engine hashes the same logical value the same way, deterministically:
// booleans and numbers to canonical decimal strings ('1'/'0' for booleans,
// and one plain-decimal form for a number and the equivalent decimal string —
// exponents expand digit-exactly, so a JavaScript 1e-7 and a NUMERIC text
// '0.0000001' both become '0.0000001'), timestamps to ISO UTC
// (`YYYY-MM-DDTHH:mm:ss.sssZ`, with sub-millisecond fractions preserved
// verbatim), null unchanged. These shared forms are kept as best-effort
// cross-engine alignment; the gate is same-engine reproducibility, and each
// normalisation is deterministic on one engine.
// Text is preserved exactly: a column that stores text holds text, so a
// value like '001' or '{"a":1}' hashes as the text it is, never as the
// number or structure it looks like, and any change to that text changes the
// row digest. Two deliberate exceptions, both kept so the dialects stay
// close: a string the driver returns for a numeric column (PostgreSQL NUMERIC
// and BIGINT arrive as text) normalises as a number, and a string that is a
// real ISO timestamp normalises to UTC, because seeds store timestamps as
// TEXT on SQLite and as timestamp types on PostgreSQL while the driver may
// render either as a string. Fractional seconds beyond milliseconds never
// round through Date: the whole-second instant is converted and the original
// fraction is appended exactly, so distinct sub-millisecond values stay
// distinct. A date-only string (`YYYY-MM-DD`) is left untouched.
// On PostgreSQL the manifest SELECT reads date/time/timestamp columns as
// lossless text — date as `YYYY-MM-DD`, timestamps as an explicit UTC instant
// with full microsecond precision — never the driver's parsed form: the
// driver routes timestamptz through Date, which keeps only milliseconds.
// Three further rules keep the reads deterministic: a timestamp with no
// explicit offset is parsed as UTC, never in the process-local zone; a SQL
// DATE column hashes its calendar day (`YYYY-MM-DD`), whether the driver
// returned a Date or date-only text; and numeric strings canonicalise
// exactly, without a round trip through a binary floating-point number, so
// '12000.0000000000001' never collapses onto '12000' while '1.50' still
// normalises to '1.5' and a number expands to the same plain-decimal form.
// JSON columns are never parsed into JavaScript: JSON.parse rounds large
// integers and conflates JSON scalar types. A JSON column — declared type
// `json`/`jsonb`, or on SQLite a column named in a json_valid(<column>) CHECK
// constraint (detected from the table's own sqlite_master.sql entry, so
// diary_entry_versions.snapshot, TEXT with that guard on SQLite and JSONB on
// PostgreSQL, is covered from the real migration schema) — hashes the
// dialect-native stored text exactly. SQLite keeps the stored TEXT (the seed
// writes canonical text; same-engine reproducibility is what matters), and
// the PostgreSQL manifest SELECT reads the column as column::text, whose form
// is canonical per engine: jsonb canonicalises on storage, json preserves its
// stored text. A JSON change — including a large-integer change — therefore
// moves the row digest on the same engine, while cross-engine text and
// key-order differences are documented best-effort, not gate failures.
// Time-only values (`TIME` on PostgreSQL, TEXT on SQLite) follow the same
// rule: the dialect-native text is hashed.
// canonicalJson() serialises the normalised value with sorted object keys and
// no whitespace, so equal content always produces identical bytes.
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
// A timestamp carries a date and a time; a date alone (YYYY-MM-DD) is left as
// it is. Offsets and the space separator are accepted and normalised to UTC.
const TIMESTAMP_STRING = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:?\d{2})?$/;
// The same grammar with capture groups, used by the precision-preserving
// canonicalisation. An explicit offset (`Z` or `±HH[:]MM`) ends the
// timestamp; without one the value is a UTC timestamp and must never be read
// through the process zone.
const TIMESTAMP_PARTS = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?(Z|[+-]\d{2}:?\d{2})?$/;
// Declared column types whose string values are numbers the driver rendered
// as text (PostgreSQL NUMERIC and BIGINT, and their SQLite affinities).
const NUMERIC_TYPE = /\b(?:tinyint|smallint|mediumint|int|integer|bigint|serial|numeric|decimal|real|float|double)\b/i;
// A SQL DATE column holds a calendar day. PostgreSQL and PGlite hand the day
// over as a Date at midnight; SQLite keeps date-only text. The manifest SELECT
// renders it as `YYYY-MM-DD` text on PostgreSQL (see TEMPORAL_TYPES), so both
// engines hash the calendar day from the same text form.
const DATE_TYPE = /\bdate\b/i;
// Declared column types whose values the manifest SELECT reads as lossless
// text on PostgreSQL instead of the driver's parsed form. pg.mjs parses
// timestamptz through Date, which truncates sub-millisecond fractions before
// the canonicaliser can see them; text keeps every digit. SQLite is
// unaffected: its driver returns temporal values as text already.
const TEMPORAL_TYPES = new Set([
  'date',
  'timestamp with time zone',
  'timestamp without time zone',
  'time with time zone',
  'time without time zone',
]);

// Declared column types that hold JSON documents (`json`, `jsonb`). A JSON
// column hashes the dialect-native stored text exactly: SQLite keeps the
// stored TEXT, and the PostgreSQL manifest SELECT reads the column as
// column::text. The value is never parsed into JavaScript, so large integers,
// JSON scalar types and key order stay exactly as the engine stores them.
const JSON_TYPE = /\bjsonb?\b/i;

// A json_valid(<column>) CHECK constraint in a SQLite CREATE TABLE marks a
// column that stores a JSON document even though its declared type is TEXT
// (diary_entry_versions.snapshot is declared exactly that way in migration
// 045). sqlite_master.sql keeps the original statement text, so the manifest
// detects these columns from the real schema, never from a table name.
const JSON_VALID_COLUMN = /\bjson_valid\s*\(\s*(?:"([A-Za-z_][A-Za-z0-9_$]*)"|`([A-Za-z_][A-Za-z0-9_$]*)`|([A-Za-z_][A-Za-z0-9_$]*))\s*\)/gi;

// Canonical decimal text for a plain decimal string, without any round trip
// through a binary floating-point number: sign, leading zeros and trailing
// fractional zeros are normalised away and every significant digit survives,
// so '1.50' becomes '1.5', '0007' becomes '7' and '.5' becomes '0.5', while
// '12000.0000000000001' keeps its exact digits and never collapses onto
// '12000'. Returns null for anything else (exponents, non-decimal text),
// which keeps the previous behaviour.
function canonicalDecimalText(text) {
  const match = /^([+-]?)(\d*)(?:\.(\d*))?$/.exec(text.trim());
  if (!match) return null;
  const integer = match[2] ?? '';
  const fraction = match[3] ?? '';
  if (!integer && !fraction) return null;
  const digits = (integer + fraction).replace(/^0+/, '');
  if (!digits) return '0';
  const whole = integer.replace(/^0+/, '') || '0';
  const part = fraction.replace(/0+$/, '');
  return `${match[1] === '-' ? '-' : ''}${whole}${part ? `.${part}` : ''}`;
}

// Canonical decimal string for a number, whatever representation the driver
// returned: 1.5, "1.50" and "1.5e0" all become "1.5". Plain decimal strings
// canonicalise exactly (canonicalDecimalText), never through a binary
// floating-point number. Number values, and strings the driver rendered with
// an exponent, expand to the same plain-decimal form from the number's
// shortest round-trip representation, so a JavaScript 1e-7 and the PostgreSQL
// NUMERIC text "0.0000001" share one canonical string.
function canonicalNumberString(source) {
  if (typeof source === 'string') {
    const exact = canonicalDecimalText(source);
    if (exact !== null) return exact;
    const number = Number(source);
    if (!Number.isFinite(number)) return source;
    return plainDecimalNumber(number);
  }
  return plainDecimalNumber(source);
}

// Plain-decimal expansion of a finite JavaScript number. An exponent in the
// shortest round-trip rendering shifts the point digit-exactly — no digit is
// dropped or invented — and the result normalises like any decimal string, so
// the number and the equivalent decimal string canonicalise identically.
function plainDecimalNumber(number) {
  if (!Number.isFinite(number)) return String(number);
  const text = number.toString();
  const exponent = /^(-?)(\d+)(?:\.(\d+))?[eE]([+-]?\d+)$/.exec(text);
  if (!exponent) return canonicalDecimalText(text) ?? text;
  const [, sign, integer, fraction = '', power] = exponent;
  const digits = integer + fraction;
  const point = integer.length + Number(power);
  const plain = point <= 0
    ? `0.${'0'.repeat(-point)}${digits}`
    : point >= digits.length
      ? `${digits}${'0'.repeat(point - digits.length)}`
      : `${digits.slice(0, point)}.${digits.slice(point)}`;
  return canonicalDecimalText(`${sign}${plain}`);
}

// Canonical UTC text for a timestamp string, without losing fractional
// precision. Date parsing keeps only millisecond fractions, so routing the
// whole string through Date collapses '2026-12-08T08:30:00.123001Z' and
// '...123999Z' onto the same '...123Z'. Split the components out instead,
// convert the whole-second UTC instant through Date (offset included; no
// offset means UTC, never the process-local zone), and append the original
// fraction exactly: up to three digits keep the millisecond rendering
// (padded), more digits survive verbatim with only trailing zeros trimmed,
// so every distinct sub-millisecond value stays distinct. Returns null when
// the instant is not real, keeping the previous fall-through behaviour.
function canonicalTimestampString(text) {
  const normalized = text.includes('T') ? text : text.replace(' ', 'T');
  const match = TIMESTAMP_PARTS.exec(normalized);
  if (!match) return null;
  const [, day, hour, minute, second, fraction = '', offset = ''] = match;
  const instant = new Date(`${day}T${hour}:${minute}:${second}${offset || 'Z'}`);
  if (Number.isNaN(instant.getTime())) return null;
  const trimmed = fraction.replace(/0+$/, '');
  const digits = trimmed.length <= 3 ? trimmed.padEnd(3, '0') : trimmed;
  return `${instant.toISOString().slice(0, 19)}.${digits}Z`;
}

function canonicalString(value, columnType) {
  // Text is preserved exactly: numeric-looking and JSON-looking strings keep
  // their exact bytes, so '001' and '1' (or '{"a":1}' and a parsed object)
  // can never produce the same fingerprint. The two exceptions below exist
  // only to keep the dialects close (best-effort), never to reinterpret text.
  if (NUMERIC_TYPE.test(columnType ?? '')) return canonicalNumberString(value);
  if (TIMESTAMP_STRING.test(value)) {
    const canonical = canonicalTimestampString(value);
    if (canonical !== null) return canonical;
  }
  return value;
}

// Canonical scalar value for one covered column. `columnType` is the declared
// type (PostgreSQL data_type, or the SQLite declared type with json_valid
// columns marked 'json'). A JSON column hashes the dialect-native stored text
// exactly and is never parsed into JavaScript: both SELECTs hand it over as
// text (stored TEXT on SQLite, column::text on PostgreSQL), so large
// integers, JSON scalar types and key order stay exactly as the engine stores
// them. The fall-through below is defensive only, for a driver that hands a
// JSON column over as a structured value despite the SELECT cast.
export function canonicalScalar(value, columnType = null) {
  if (value === null || value === undefined) return null;
  if (JSON_TYPE.test(columnType ?? '')) {
    if (typeof value === 'string') return value;
  }
  if (value instanceof Date) {
    // A SQL DATE column holds a calendar day: hash the day, not the full
    // instant, so a returned Date and date-only text hash alike.
    if (DATE_TYPE.test(columnType ?? '')) return value.toISOString().slice(0, 10);
    return value.toISOString();
  }
  if (typeof value === 'boolean') return value ? '1' : '0';
  if (typeof value === 'bigint') return value.toString();
  if (typeof value === 'number') return canonicalNumberString(value);
  if (typeof value === 'string') return canonicalString(value, columnType);
  if (Array.isArray(value)) return value.map(item => canonicalScalar(item));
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

// PostgreSQL-only: the lossless text expression for a temporal column. Dates
// and times cast to text hash their dialect-native text form; timestamps
// render as an explicit UTC instant with full microsecond precision, which
// the canonicaliser normalises exactly like SQLite's no-offset text (UTC,
// fraction preserved). The driver's parsed form is never used for these
// columns: Date keeps only millisecond fractions, collapsing '...123001Z'
// onto '...123999Z'. Rendering in UTC also makes the text independent of the
// connection's session time zone.
function temporalSelect(column, type) {
  const name = quoteIdentifier(column);
  // The expression replaces the bare column, so alias it back to the column
  // name: without the alias the driver would return the row under the
  // expression text and the column would read as undefined (null).
  const alias = ` AS ${name}`;
  switch (type) {
    case 'date':
    case 'time with time zone':
    case 'time without time zone':
      return `${name}::text${alias}`;
    case 'timestamp with time zone':
    case 'timestamp without time zone':
      return `to_char(${name} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')${alias}`;
    default:
      return name;
  }
}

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
    // SQLite keeps the original CREATE TABLE text in sqlite_master.sql: a
    // column named in a json_valid(...) CHECK constraint holds a JSON
    // document regardless of its declared type (diary_entry_versions.snapshot
    // is TEXT with exactly that guard, where PostgreSQL declares JSONB).
    // Detect it from the real schema so the column is treated as a JSON
    // column and its stored text is hashed exactly, never through the SQL
    // scalar rules.
    const master = await db.get(
      `SELECT sql FROM main.sqlite_master WHERE type = 'table' AND name = ?`, table);
    const jsonColumns = new Set(
      [...(master?.sql ?? '').matchAll(JSON_VALID_COLUMN)].map(match => match[1] ?? match[2] ?? match[3]));
    return {
      columns: info.map(column => column.name),
      keyColumns,
      types: Object.fromEntries(info.map(column => [column.name, jsonColumns.has(column.name) ? 'json' : column.type])),
    };
  }
  const columns = (await db.all(`SELECT column_name, data_type FROM information_schema.columns
      WHERE table_schema = current_schema() AND table_name = ? ORDER BY ordinal_position`, table));
  const keyColumns = (await db.all(`SELECT kcu.column_name FROM information_schema.table_constraints AS tc
      JOIN information_schema.key_column_usage AS kcu
        ON kcu.constraint_name = tc.constraint_name AND kcu.table_schema = tc.table_schema
      WHERE tc.constraint_type = 'PRIMARY KEY' AND tc.table_schema = current_schema() AND tc.table_name = ?
      ORDER BY kcu.ordinal_position`, table))
    .map(column => column.column_name);
  return {
    columns: columns.map(column => column.column_name),
    keyColumns,
    types: Object.fromEntries(columns.map(column => [column.column_name, column.data_type])),
  };
}

// Every covered-table read happens inside one read transaction, so the
// manifest always describes a single consistent snapshot: a commit that lands
// while the manifest is being built can never leak a mix of pre- and
// post-commit rows into it. SQLite: BEGIN..COMMIT on the storage's one
// connection — the first read pins the shared lock and the snapshot until
// COMMIT. PostgreSQL: REPEATABLE READ, READ ONLY on a dedicated connection —
// every statement sees the snapshot fixed at the first read, and no schema
// initialisation or migration can run. Nothing is written; the transaction is
// rolled back on error and is never held after the manifest is built.
async function readSnapshot(db, sqlite, fn) {
  if (sqlite) return db.transaction(fn);
  return db.transaction(async tx => {
    // SET TRANSACTION must be the first statement of the transaction.
    await tx.exec('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY');
    return fn(tx);
  });
}

export async function buildManifest(db, { dataset = 'demo', seedVersion = null, referenceDay = null } = {}) {
  await requireDemoDatabase(db, { readOnly: true });
  if (typeof dataset !== 'string' || !dataset.trim()) throw new Error('The manifest dataset must be a non-empty string.');
  if (seedVersion !== null && seedVersion !== undefined && typeof seedVersion !== 'string') {
    throw new Error('The manifest seed version must be a string or null.');
  }
  if (referenceDay !== null && referenceDay !== undefined) assertReferenceDay(referenceDay);

  const sqlite = await demoDatabaseIsSqlite(db);
  const dialect = sqlite ? 'sqlite' : 'pg';
  const tables = await readSnapshot(db, sqlite, async read => {
    const built = {};
    for (const table of await discoverTables(read, sqlite)) {
      const { columns, keyColumns, types } = await tableSchema(read, sqlite, table);
      const hashed = columns.filter(column => !EXCLUDED_COLUMNS.includes(column));
      if (keyColumns.some(column => EXCLUDED_COLUMNS.includes(column))) {
        throw new Error(`Excluded column participates in the primary key of ${table}: refusing to cover it.`);
      }
      // PostgreSQL temporal columns are selected as lossless text so
      // sub-millisecond fractions reach the canonicaliser intact, and JSON
      // columns as column::text so the dialect-native stored text is hashed,
      // never a JavaScript-parsed value; SQLite selects every column
      // unchanged (a JSON column is stored TEXT already).
      const selectList = hashed.map(column => {
        if (sqlite) return quoteIdentifier(column);
        const type = String(types[column] ?? '').toLowerCase();
        if (TEMPORAL_TYPES.has(type)) return temporalSelect(column, type);
        if (JSON_TYPE.test(type)) return `${quoteIdentifier(column)}::text AS ${quoteIdentifier(column)}`;
        return quoteIdentifier(column);
      }).join(', ');
      const rows = await read.all(`SELECT ${selectList} FROM ${quoteIdentifier(table)}`);
      const entries = rows.map(row => {
        const canonical = {};
        for (const column of hashed) canonical[column] = canonicalScalar(row[column], types[column]);
        const json = serialize(canonical);
        // Primary key values form the row key; a table without one falls back to
        // its own digest, which is a stable canonical order and a unique key per
        // content. Duplicate rows share one key and one digest: their
        // multiplicity is guarded by the multiset comparison in verifyManifest,
        // not by `count` alone.
        const key = keyColumns.length ? keyColumns.map(column => row[column]) : sha256(json);
        return { key, sha256: sha256(json) };
      });
      entries.sort((a, b) => {
        const left = canonicalJson(a.key);
        const right = canonicalJson(b.key);
        return left < right ? -1 : left > right ? 1 : 0;
      });
      built[table] = { count: entries.length, sha256: sha256(canonicalJson(entries)), rows: entries };
    }
    return built;
  });
  const aggregate_sha256 = sha256(canonicalJson({
    format_version: FORMAT_VERSION,
    dialect,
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
    dialect,
    dataset,
    seed_version: seedVersion ?? null,
    reference_day: referenceDay ?? null,
    tables,
    aggregate_sha256,
  };
}

// A row key maps to the digest of the row it names. Keys are unique per
// covered table; the map form keeps the comparison linear. Both sides are
// normalised with canonicalJson first: a key is the primary key value list,
// serialised to the same text whether it was read from a manifest file or
// built in memory. Malformed entries are skipped here and reported separately
// as row-shape differences, so they never take part in the comparison.
function rowMap(rows = []) {
  const map = new Map();
  for (const row of rows) {
    if (!row || typeof row !== 'object' || Array.isArray(row)
        || row.key === undefined || row.key === null || typeof row.sha256 !== 'string') continue;
    map.set(canonicalJson(row.key), row);
  }
  return map;
}

// How many well-formed rows each key names. rowMap collapses duplicates into
// one entry per key; the multiplicity this returns keeps the multiset of a
// table, which a table without a primary key needs because two identical
// rows share their digest key.
function rowMultiplicity(rows = []) {
  const counts = new Map();
  for (const row of rows) {
    if (!row || typeof row !== 'object' || Array.isArray(row)
        || row.key === undefined || row.key === null || typeof row.sha256 !== 'string') continue;
    const key = canonicalJson(row.key);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts;
}

// The aggregate digest buildManifest computes, recomputed from recorded
// metadata and rows: tables in discovery (name) order. This is the check that
// the recorded document is self-consistent, independent of the database.
function aggregateDigest(recorded) {
  return sha256(canonicalJson({
    format_version: FORMAT_VERSION,
    dialect: recorded.dialect ?? null,
    dataset: recorded.dataset ?? 'demo',
    seed_version: recorded.seed_version ?? null,
    reference_day: recorded.reference_day ?? null,
    tables: Object.keys(recorded.tables ?? {}).sort().map(name => {
      const entry = recorded.tables[name] ?? {};
      return { name, count: entry.count, sha256: entry.sha256, rows: entry.rows };
    }),
  }));
}

export async function verifyManifest(db, expected) {
  await requireDemoDatabase(db, { readOnly: true });
  // The manifest file is canonical JSON: numbers travel as canonical strings.
  if (!expected || typeof expected !== 'object' || Array.isArray(expected)
      || String(expected.format_version) !== String(FORMAT_VERSION)) {
    throw new Error(`Unsupported manifest format version: ${expected?.format_version ?? 'missing'}.`);
  }
  // The dialect is compared first. A manifest recorded on the other engine —
  // or a legacy manifest without a dialect — fails with this one difference
  // and is never reported as a content mismatch: the two engines' JSON text
  // forms (and time-only text) may legitimately differ, and the aggregate is
  // defined per dialect, so no content comparison could pass anyway.
  const actualDialect = (await demoDatabaseIsSqlite(db)) ? 'sqlite' : 'pg';
  if (expected.dialect !== actualDialect) {
    return {
      ok: false,
      differences: [{ reason: 'dialect', expected: expected.dialect ?? null, actual: actualDialect }],
    };
  }
  const actual = await buildManifest(db, {
    dataset: typeof expected.dataset === 'string' && expected.dataset.trim() ? expected.dataset : 'demo',
    seedVersion: expected.seed_version ?? null,
    referenceDay: expected.reference_day ?? null,
  });
  const differences = [];

  // The recorded document is validated and checked for self-consistency
  // before it can name differences: every table entry carries an ordered row
  // fingerprint list that must hash to the recorded table digest, and the
  // recorded metadata and rows must hash to the recorded aggregate digest.
  // A corrupted row digest, a shortened fingerprint list or a removed list
  // therefore fails even when the table and aggregate strings were left
  // untouched.
  const recordedTables = expected.tables !== undefined && expected.tables !== null
      && typeof expected.tables === 'object' && !Array.isArray(expected.tables)
    ? expected.tables
    : null;
  if (recordedTables === null) {
    differences.push({ reason: 'tables', expected: 'object of table entries', actual: typeof expected.tables });
  }

  const names = [...new Set([...Object.keys(recordedTables ?? {}), ...Object.keys(actual.tables)])].sort();
  for (const table of names) {
    const want = recordedTables?.[table];
    const have = actual.tables[table];
    if (want === undefined) { differences.push({ table, reason: 'extra-table', actual: have.count }); continue; }
    if (want === null || typeof want !== 'object' || Array.isArray(want)) {
      differences.push({ table, reason: 'table-shape' });
      continue;
    }
    if (!have) { differences.push({ table, reason: 'missing-table', expected: want.count }); continue; }
    const rows = Array.isArray(want.rows) ? want.rows : null;
    if (rows === null) differences.push({ table, reason: 'row-list', expected: 'array of { key, sha256 }', actual: typeof want.rows });
    const wellFormed = (rows ?? []).filter(row => row && typeof row === 'object' && !Array.isArray(row)
      && row.key !== undefined && row.key !== null && typeof row.sha256 === 'string');
    if (rows && wellFormed.length !== rows.length) {
      differences.push({ table, reason: 'row-shape', expected: wellFormed.length, actual: rows.length });
    }
    if (canonicalJson(want.count) !== canonicalJson(have.count)) {
      differences.push({ table, reason: 'count', expected: want.count, actual: have.count });
    }
    // The recorded rows must hash to the recorded table digest.
    const recordedTableSha = sha256(canonicalJson(rows ?? []));
    if (want.sha256 !== recordedTableSha) {
      differences.push({ table, reason: 'table-hash', expected: want.sha256, actual: recordedTableSha });
    }
    // The recorded rows must equal the rebuilt rows, whether or not the
    // table digests agree.
    const expectedRows = rows ? rowMap(rows) : null;
    const actualRows = rowMap(have.rows);
    const keys = expectedRows
      ? [...new Set([...expectedRows.keys(), ...actualRows.keys()])].sort()
      : [...actualRows.keys()].sort();
    for (const key of keys) {
      const expectedRow = expectedRows?.get(key);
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
    // A Map keyed by row key collapses duplicates: for a table without a
    // primary key two identical rows share their digest key, so a change of
    // row multiplicity alone (a,a,b -> a,b,b) looks equal in the comparison
    // above and keeps the same `count`. Compare how many rows each key names
    // and report a multiplicity-only change; a key present on one side only
    // is already reported as missing-row or extra-row above.
    const expectedMultiplicity = rowMultiplicity(rows ?? []);
    const actualMultiplicity = rowMultiplicity(have.rows ?? []);
    for (const key of [...new Set([...expectedMultiplicity.keys(), ...actualMultiplicity.keys()])].sort()) {
      const expectedCount = expectedMultiplicity.get(key) ?? 0;
      const actualCount = actualMultiplicity.get(key) ?? 0;
      if (expectedCount === actualCount || expectedCount === 0 || actualCount === 0) continue;
      differences.push({ table, key, reason: 'row-multiset', expected: expectedCount, actual: actualCount });
    }
  }
  // The recorded metadata and rows must hash to the recorded aggregate.
  const recomputedAggregate = aggregateDigest(expected);
  if (expected.aggregate_sha256 !== recomputedAggregate) {
    differences.push({ reason: 'aggregate', expected: expected.aggregate_sha256 ?? null, actual: recomputedAggregate });
  }
  return { ok: differences.length === 0, differences };
}
