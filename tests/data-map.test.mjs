// Tests for the declarative privacy data map (`server/data-map.mjs`) and its
// `data_map` preflight check. No database server and no external dependency:
// everything is read from the canonical schema fixture in this checkout, and
// negative cases inject synthetic tables, columns and maps.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  DATA_CLASSES, DATA_MAP, DATA_MAP_RETENTION_KEYS, DATA_MAP_STORES, ERASURE_MODES,
  checkDataMapCoverage, dataMapSummary, loadCanonicalSchema, lookupDataMap,
  schemaTables, validateDataMap,
} from '../server/data-map.mjs';
import { checkPrivacy } from '../scripts/privacy-check.mjs';

const schema = JSON.parse(readFileSync(
  new URL('./fixtures/migrations/sqlite.schema.json', import.meta.url), 'utf8'));
const canonicalTables = Object.keys(schema).filter(key => key.startsWith('table ')).map(key => key.slice(6));

// A synthetic approved notice, mirroring the conservative fixture of
// `tests/privacy-check.test.mjs`; only the data_map check is asserted here.
function approvedConfig() {
  return {
    notice: {
      state: 'approved', scope: 'instance', version: '1.0-synthetic', changeClass: 'editorial', approvedBy: 'Synthetic reviewer',
      approvedAt: '2026-11-25', reviewRef: 'TEST-H3-2B',
    },
    updatedAt: '2026-11-25',
    operator: { name: 'Synthetic Controller', address: 'Fictional postal address', privacyEmail: 'privacy@controller.test' },
    purposes: [{ purpose: 'Manage synthetic accounts', legalBasis: 'Synthetic contract basis' }],
    legalBases: ['Synthetic contract basis'],
    services: [{ name: 'Nominatim / OpenStreetMap', purpose: 'Address search', role: 'Recipient', location: 'Global', transfer: 'None declared' }],
    retention: {
      activeSessions: { period: '7 days', basis: 'Synthetic session lifetime' },
      expiredSessions: { period: '30 days', basis: 'Synthetic security window' },
      authEvents: { period: '90 days', basis: 'Synthetic audit window' },
      signupRequests: { period: '30 days', basis: 'Synthetic review window' },
      applicationLogs: { period: '30 days', basis: 'Synthetic diagnostics window' },
      backups: { period: 'Configured by the operator', basis: 'Synthetic recovery window' },
    },
    rights: 'Synthetic rights description',
    complaintAuthority: 'Fictional supervisory authority',
  };
}

const conservativeEnv = () => ({
  NODE_ENV: 'production',
  APP_ENV: 'production',
  HOST: '127.0.0.1',
  PUBLIC_URL: 'https://console.example.invalid',
  PRIVACY_NOTICE_URL: 'https://console.example.invalid/privacy',
  PRIVACY_CONFIG_JSON: JSON.stringify(approvedConfig()),
  PRIVACY_BACKUP_ATTESTED: '1',
  PRIVACY_RETENTION_SCHEDULED: '1',
  PRIVACY_PROXY_LOG_REDACTION: '1',
});

const clone = entry => JSON.parse(JSON.stringify(entry));
const check = (result, id) => result.checks.find(entry => entry.id === id);

test('the data map covers the canonical schema: every table and every column', () => {
  assert.equal(DATA_MAP.length, 151);
  const canonical = schemaTables(schema);
  assert.deepEqual(new Set(DATA_MAP.map(entry => entry.table)), new Set(canonicalTables));
  for (const entry of DATA_MAP) {
    assert.deepEqual(new Set(entry.columns), canonical.get(entry.table), `columns of ${entry.table}`);
  }
  assert.equal(validateDataMap().ok, true);
  assert.deepEqual(checkDataMapCoverage(DATA_MAP, schema), {
    ok: true, missingTables: [], staleTables: [], missingColumns: {}, staleColumns: {},
  });
});

test('every entry carries the conservative, fixed vocabulary', () => {
  for (const entry of DATA_MAP) {
    assert.ok(DATA_CLASSES.includes(entry.dataClass), `${entry.table} dataClass`);
    assert.ok(ERASURE_MODES.includes(entry.erasureMode), `${entry.table} erasureMode`);
    assert.deepEqual(entry.stores, DATA_MAP_STORES, `${entry.table} stores`);
    assert.deepEqual(entry.candidateBases, ['controller_to_confirm'], `${entry.table} candidateBases`);
    assert.deepEqual(entry.purposes.map(purpose => typeof purpose), ['string'], `${entry.table} purposes`);
    for (const flag of ['export', 'exposedToAI', 'reviewRequired']) {
      assert.equal(typeof entry[flag], 'boolean', `${entry.table} ${flag}`);
    }
    if (entry.retentionKey === 'unset') {
      assert.ok(entry.retentionNote, `${entry.table} unset retention needs a reason`);
    } else {
      assert.ok(DATA_MAP_RETENTION_KEYS.includes(entry.retentionKey), `${entry.table} retentionKey`);
    }
  }
});

test('a duplicate table entry is rejected', () => {
  const result = validateDataMap([...DATA_MAP, clone(DATA_MAP[0])]);
  assert.equal(result.ok, false);
  assert.ok(result.errors.some(error => error.includes('duplicate table entry')));
});

test('a duplicate column in one entry is rejected', () => {
  const broken = DATA_MAP.map(clone);
  broken[0].columns.push(broken[0].columns[0]);
  const result = validateDataMap(broken);
  assert.equal(result.ok, false);
  assert.ok(result.errors.some(error => error.includes('duplicate column names')));
});

test('unknown dataClass, erasureMode and retentionKey are rejected', () => {
  for (const [field, value, needle] of [
    ['dataClass', 'mystery', 'unknown dataClass'],
    ['erasureMode', 'shred', 'unknown erasureMode'],
    ['retentionKey', 'decades', 'unknown retentionKey'],
  ]) {
    const broken = DATA_MAP.map(clone);
    broken[0][field] = value;
    const result = validateDataMap(broken);
    assert.equal(result.ok, false, field);
    assert.ok(result.errors.some(error => error.includes(needle)), `${field}: ${result.errors}`);
  }
});

test("retentionKey 'unset' without a reason is rejected", () => {
  const broken = DATA_MAP.map(clone);
  broken[0].retentionKey = 'unset';
  delete broken[0].retentionNote;
  const result = validateDataMap(broken);
  assert.equal(result.ok, false);
  assert.ok(result.errors.some(error => error.includes("needs a retentionNote")));
});

test('a synthetic extra table in the injected schema fails coverage', () => {
  const extended = { ...schema, 'table synthetic_extra': { columns: [{ name: 'id' }] } };
  const result = checkDataMapCoverage(DATA_MAP, extended);
  assert.equal(result.ok, false);
  assert.deepEqual(result.missingTables, ['synthetic_extra']);
});

test('a synthetic extra column in the injected schema fails coverage', () => {
  const extended = { ...schema, 'table users': { columns: [...schema['table users'].columns, { name: 'synthetic_column' }] } };
  const result = checkDataMapCoverage(DATA_MAP, extended);
  assert.equal(result.ok, false);
  assert.deepEqual(result.missingColumns, { users: ['synthetic_column'] });
});

test('a stale map table fails coverage', () => {
  const result = checkDataMapCoverage([...DATA_MAP, { ...clone(DATA_MAP[0]), table: 'stale_table' }], schema);
  assert.equal(result.ok, false);
  assert.deepEqual(result.staleTables, ['stale_table']);
});

test('a stale map column fails coverage', () => {
  const extended = DATA_MAP.map(entry => entry.table === 'users'
    ? { ...clone(entry), columns: [...entry.columns, 'stale_column'] }
    : clone(entry));
  const result = checkDataMapCoverage(extended, schema);
  assert.equal(result.ok, false);
  assert.deepEqual(result.staleColumns, { users: ['stale_column'] });
});

test('lookupDataMap finds canonical tables and rejects unknown ones', () => {
  const users = lookupDataMap('users');
  assert.ok(users);
  assert.ok(users.columns.includes('email'));
  assert.equal(lookupDataMap('no_such_table'), undefined);
});

test('personnel fitness records stay outside exports and the assistant data matrix', () => {
  // H3-6d boundary, stated declaratively: the certifications table has no
  // export path and is never exposed to the assistant, so the excluded
  // structured medical category cannot leak through either channel.
  const certifications = lookupDataMap('employee_certifications');
  assert.ok(certifications);
  assert.equal(certifications.export, false, 'employee_certifications must not be exported');
  assert.equal(certifications.exposedToAI, false, 'employee_certifications must stay outside the assistant readable families');
});

test('idempotency_keys is a functional replay cache excluded from retention cleanup', () => {
  const entry = DATA_MAP.find(item => item.table === 'idempotency_keys');
  assert.ok(entry);
  assert.match(entry.retentionNote, /excluded from retention cleanup/i);
  assert.match(entry.retentionNote, /30-day offline replay window/i);
  assert.match(entry.retentionNote, /manual purge/i);
});

test('the summary is counts only: no table, column, purpose or secret value leaks', () => {
  const summary = dataMapSummary();
  assert.deepEqual(Object.keys(summary), [
    'tables', 'columns', 'reviewRequired', 'exported', 'exposedToAI', 'byDataClass', 'byErasureMode',
  ]);
  assert.equal(summary.tables, 151);
  assert.ok(summary.columns > 0);
  assert.equal(typeof summary.reviewRequired, 'number');
  for (const value of Object.values(summary.byDataClass)) assert.equal(typeof value, 'number');
  for (const value of Object.values(summary.byErasureMode)) assert.equal(typeof value, 'number');
  const text = JSON.stringify(summary);
  for (const needle of ['users', 'sessions', 'email', 'retentionNote', 'password', 'token']) {
    assert.ok(!text.includes(needle), `summary must not contain ${needle}`);
  }
});

test('the canonical schema is readable regardless of the working directory', () => {
  const cwd = process.cwd();
  try {
    process.chdir('/');
    const canonical = loadCanonicalSchema();
    assert.deepEqual(
      Object.keys(canonical).filter(key => key.startsWith('table ')).length, 151);
  } finally {
    process.chdir(cwd);
  }
});

test('the data_map preflight warns on the conservative map and fails on negative inputs', () => {
  const env = conservativeEnv();
  const config = approvedConfig();

  // Current committed map: coverage passes, controller confirmation is a warning.
  const current = checkPrivacy({ env, config });
  assert.equal(check(current, 'data_map').status, 'warn');
  assert.match(check(current, 'data_map').message, /covers all 151 canonical tables/);
  assert.match(check(current, 'data_map').message, /controller confirmation/);
  assert.equal(current.summary.fail, 0);

  // A schema that adds a table fails the check, via the injected schema.
  const extended = { ...schema, 'table synthetic_extra': { columns: [{ name: 'id' }] } };
  const unmapped = checkPrivacy({ env, config, schema: extended });
  assert.equal(check(unmapped, 'data_map').status, 'fail');
  assert.match(check(unmapped, 'data_map').message, /does not cover the canonical schema/);

  // A malformed map fails the check.
  const malformed = checkPrivacy({ env, config, dataMap: [{ table: 'users', columns: ['id'], dataClass: 'mystery' }] });
  assert.equal(check(malformed, 'data_map').status, 'fail');
  assert.match(check(malformed, 'data_map').message, /malformed/);

  // A fully confirmed map passes: no invented bases, no residual.
  const confirmed = DATA_MAP.map(entry => ({ ...clone(entry), reviewRequired: false }));
  const clean = checkPrivacy({ env, config, dataMap: confirmed });
  assert.equal(check(clean, 'data_map').status, 'pass');
  assert.match(check(clean, 'data_map').message, /no entry awaits controller confirmation/);
});

test('the data_map check never echoes a map value or a secret', () => {
  const canary = 'canary-synthetic-secret-value';
  const env = conservativeEnv();
  env.ASSISTANT_API_KEY = canary;
  const result = checkPrivacy({ env, config: approvedConfig() });
  assert.ok(!JSON.stringify(result).includes(canary));
  const message = check(result, 'data_map').message;
  assert.ok(!message.includes('controller.test'));
});
