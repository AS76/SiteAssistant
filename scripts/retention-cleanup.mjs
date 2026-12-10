import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { openDb, closeDb } from '../server/db.mjs';
import { applyRetention, parseRetentionArgs, planRetention, retentionPolicy } from '../server/retention.mjs';

// Single entry point for the periodic job and for a manual run. The same
// function is exercised by tests, so the scheduled path cannot drift from the
// reviewed one.
export async function runRetentionJob(db, { apply, now = new Date(), log = () => {} } = {}) {
  const plan = await planRetention(db, { now, policy: retentionPolicy() });
  return applyRetention(db, plan, { apply, now, log });
}

function logger(logFile) {
  return entry => {
    const line = JSON.stringify(entry);
    console.log(line);
    if (!logFile) return;
    try {
      appendFileSync(logFile, `${line}\n`);
    } catch (error) {
      console.error(`Retention log write failed: ${error.message}`);
    }
  };
}

async function main() {
  const argv = process.argv.slice(2).filter(arg => arg !== '--json');
  const { apply } = parseRetentionArgs(argv);
  const log = logger(process.env.RETENTION_LOG_FILE?.trim() || null);
  const db = await openDb();
  try {
    const result = await runRetentionJob(db, { apply, log });
    const skipped = result.skipped || [];
    console.log(JSON.stringify({
      applied: result.applied,
      counts: result.counts,
      deleted: result.deleted,
      deactivated: result.deactivated,
      skipped,
    }));
    if (skipped.length > 0) process.exitCode = 2;
  } finally {
    if (db.isOpen) await closeDb(db);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
