import { pathToFileURL } from 'node:url';
import { openDb, closeDb } from '../server/db.mjs';
import { AccountDeletionBlockedError, deleteDeactivatedAccount } from '../server/retention.mjs';

export function parseAccountDeletionArgs(argv) {
  const apply = argv.includes('--apply');
  const index = argv.indexOf('--confirm');
  const email = index >= 0 ? argv[index + 1] : null;
  if (argv.some(arg => !['--apply', '--confirm', '--dry-run'].includes(arg) && arg !== email)) {
    throw new Error('Unknown account deletion option.');
  }
  if (apply && (!email || argv.includes('--dry-run'))) {
    throw new Error('--apply requires --confirm <email> and cannot be combined with --dry-run.');
  }
  if (!apply && email) throw new Error('--confirm is only valid with --apply.');
  return { apply, email };
}

async function main() {
  const options = parseAccountDeletionArgs(process.argv.slice(2));
  const db = await openDb();
  try {
    const account = await db.get('SELECT id FROM users WHERE lower(email) = lower(?)', options.email);
    if (!account) {
      console.log(JSON.stringify({ error: 'ACCOUNT_NOT_FOUND', email: options.email }));
      process.exitCode = 1;
      return;
    }
    const result = await deleteDeactivatedAccount(db, account.id, { apply: options.apply });
    console.log(JSON.stringify({
      applied: result.applied,
      account: result.account,
      removed: result.removed,
      blocking: result.blocking,
      safe: result.safe,
      authEvents: result.authEvents,
    }));
  } finally {
    if (db.isOpen) await closeDb(db);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    await main();
  } catch (error) {
    if (error instanceof AccountDeletionBlockedError) {
      console.log(JSON.stringify({ error: error.code, message: error.message, details: error.details }));
      process.exitCode = 1;
    } else {
      console.error(error instanceof Error ? error.message : 'Account deletion failed.');
      process.exitCode = 1;
    }
  }
}
