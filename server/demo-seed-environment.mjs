export const DEMO_SEED_MARKER = 'siteassistant-demo-v1';

// A provisioned apply appends the generation fingerprint to the existing
// marker. Keep accepting the unversioned marker so a first apply can classify a
// legacy database and fail closed at its dedicated fingerprint gate.
const validMarker = marker => marker === DEMO_SEED_MARKER
  || new RegExp(`^${DEMO_SEED_MARKER}:fgate-v1:[a-f0-9]{64}$`).test(marker ?? '');

export function requireDemoAppEnv() {
  if (process.env.APP_ENV !== 'demo') throw new Error('Demo seed operation requires APP_ENV=demo.');
}

// Runtime boundary: a database that carries the demo provisioning marker holds
// synthetic demo data and must only be served as a demo, never in production.
// Read-only and fail-closed: it never writes, migrates or seeds, and an
// unexpected query error propagates. Error messages never carry URLs or
// credentials.
export async function assertDemoRuntimeBoundary(db, env = process.env) {
  let row;
  try {
    row = await db.get('SELECT marker FROM demo_seed_environment WHERE singleton = 1');
  } catch (error) {
    if (error.code === '42P01' ||
        (error.code === 'ERR_SQLITE_ERROR' && error.message === 'no such table: demo_seed_environment')) return;
    throw error;
  }
  if (!row) return;
  if (!validMarker(row.marker)) {
    throw new Error('Invalid demo database marker.');
  }
  if (env.NODE_ENV === 'production') {
    throw new Error('Marked demo database cannot be served in production.');
  }
  if (env.APP_ENV !== 'demo') {
    throw new Error('Marked demo database requires APP_ENV=demo.');
  }
}

export async function requireDemoDatabase(db, { readOnly = false } = {}) {
  requireDemoAppEnv();
  let row;
  try {
    const lock = readOnly || await demoDatabaseIsSqlite(db) ? '' : ' FOR UPDATE';
    row = await db.get(`SELECT marker FROM demo_seed_environment WHERE singleton = 1${lock}`);
  } catch (error) {
    if (error.code !== '42P01' &&
        !(error.code === 'ERR_SQLITE_ERROR' && error.message === 'no such table: demo_seed_environment')) throw error;
    throw new Error('Missing demo_seed_environment table. Apply database migration 055 before provisioning the demo database.', { cause: error });
  }
  if (!validMarker(row?.marker)) {
    throw new Error('Demo database marker is missing or invalid.');
  }
}

// Both engines accept this expression and encode boolean literals differently.
export async function demoDatabaseIsSqlite(db) {
  return (await db.get('SELECT CAST(TRUE AS TEXT) AS value')).value === '1';
}
