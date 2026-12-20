// Versioned compatibility gate for the synthetic demo generators.
//
// The fingerprint describes the generation recipe, never the current database
// contents. Hashing the source inputs makes it independent of git metadata and
// of operational edits made after provisioning. The explicit anchor is part of
// the recipe because every generated calendar is derived from it.
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';

const VERSION = 'fgate-v1';
const SOURCES = [
  'checklists.mjs',
  'correspondence.mjs',
  'demo-fixture-dates.mjs',
  'demo-media.mjs',
  'demo-reference-day.mjs',
  'demo-seed-registry.mjs',
  'deviations.mjs',
  'seed-demo.mjs',
  'seed-northline.mjs',
  'wbs.mjs',
];

export async function demoSeedFingerprint(referenceDay) {
  const hash = createHash('sha256');
  hash.update(`${VERSION}\0reference-day\0${referenceDay}\0`);
  for (const name of SOURCES) {
    const source = await readFile(new URL(name, import.meta.url));
    hash.update(`source\0${name}\0${source.length}\0`);
    hash.update(source);
    hash.update('\0');
  }
  return `${VERSION}:${hash.digest('hex')}`;
}

export function fingerprintFromMarker(marker) {
  const match = /(?:^|:)(fgate-v1:[a-f0-9]{64})$/.exec(marker ?? '');
  return match?.[1] ?? null;
}

export function fingerprintUpgradeError(stored, requested) {
  return new Error(`Demo seed fingerprint mismatch (stored: ${stored ?? 'legacy database without fingerprint'}; requested: ${requested}). Apply refused before any database write. Reset/rebuild the synthetic demo explicitly on an empty database with npm run demo:rebuild; see docs/demo-seed-reconciliation.md.`);
}

// Call inside the seed transaction, after validating the demo marker and ledger
// schema but before any other write. A legacy database with fixtures fails
// closed. An empty ledger is the one adoption path: it is either a first seed or
// the result of an explicit reset, so it may record the current fingerprint.
export async function gateDemoSeedApply(db, { rebuild = false, anchor } = {}) {
  // With the anchor unset the two generators intentionally retain different
  // historical literal grids; they nevertheless form one compatible recipe.
  // Callers pass the anchor resolved at module load: the provisioning helper
  // restores the environment after importing, so rereading it here would
  // fingerprint the placeholder instead of the day that was actually generated.
  const resolved = anchor ?? process.env.DEMO_REFERENCE_DAY ?? 'literal-fixture-defaults';
  const requested = await demoSeedFingerprint(resolved);
  const row = await db.get('SELECT marker FROM demo_seed_environment WHERE singleton = 1');
  const stored = fingerprintFromMarker(row?.marker);
  const hasFixtures = Boolean(await db.get('SELECT 1 FROM demo_seed_records LIMIT 1'));
  if (!rebuild && hasFixtures && stored !== requested) throw fingerprintUpgradeError(stored, requested);
  if (rebuild || !hasFixtures) {
    // Replace only the fingerprint suffix; the provisioning marker itself is
    // unchanged and remains readable by older marker-validation call sites.
    const marker = String(row.marker).replace(/:fgate-v1:[a-f0-9]{64}$/, '');
    await db.run('UPDATE demo_seed_environment SET marker = ? WHERE singleton = 1', `${marker}:${requested}`);
  }
  return requested;
}
