import { pathToFileURL } from 'node:url';
import { openDb, closeDb } from '../server/db.mjs';
import { AccountDeletionBlockedError, deleteDeactivatedAccount, retentionPolicy } from '../server/retention.mjs';

export function parseAccountDeletionArgs(argv) {
  const apply = argv.includes('--apply');
  let selector = null;
  let confirm = null;
  const positional = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--apply' || arg === '--dry-run') continue;
    if (arg === '--email' || arg === '--confirm') {
      const value = argv[i + 1];
      if (!value || value.startsWith('--')) throw new Error(`${arg} requires an email.`);
      if (arg === '--email') {
        if (selector) throw new Error('An account can only be selected once.');
        selector = value;
      } else {
        if (confirm) throw new Error('--confirm can only be used once.');
        confirm = value;
      }
      i += 1;
      continue;
    }
    if (arg.startsWith('--')) throw new Error('Unknown account deletion option.');
    positional.push(arg);
  }
  if (positional.length > 1) throw new Error('Expected at most one account selector.');
  if (positional.length === 1) {
    if (selector) throw new Error('An account can only be selected once.');
    selector = positional[0];
  }
  if (apply) {
    if (argv.includes('--dry-run')) throw new Error('--apply cannot be combined with --dry-run.');
    if (!confirm) throw new Error('--apply requires --confirm <email>.');
    if (!selector) throw new Error('An account is required: pass --email <email> or an email as a positional argument.');
    if (confirm !== selector) throw new Error('--confirm email must match the account selector.');
  } else {
    if (confirm) throw new Error('--confirm is only valid with --apply.');
    if (!selector) throw new Error('An account is required: pass --email <email> or an email as a positional argument.');
  }
  return { apply, email: selector };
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
    const result = await deleteDeactivatedAccount(db, account.id, { apply: options.apply, policy: retentionPolicy() });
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
