// One shared serialization boundary for every security/authority mutation.
//
// All authority-class writes — account lifecycle, permissions, invitation
// issuance/acceptance/revocation/reissue, site creation and settings,
// memberships, roles, module access and permission overrides — run their
// top-level transaction through `withAuthMutation`. Two concurrent authority
// mutations can therefore never interleave: whichever acquires the boundary
// first commits before the next one even starts reading its rows, and the
// post-lock authority rechecks in each mutation then see committed state.
//
// - PostgreSQL: the **first statement** of the transaction takes a
//   transaction-scoped exclusive advisory lock
//   (`pg_advisory_xact_lock(namespace, key)`). PostgreSQL releases it
//   automatically on COMMIT and on ROLLBACK, so a refused mutation (for
//   example the LAST_OWNER guard) frees the boundary even when it wrote
//   nothing, and the next mutation always proceeds.
// - SQLite: one connection serves every operation through a single queue, so
//   `SqliteStorage.transaction` already serializes every write globally.
//   The helper falls back to a plain `db.transaction` there and keeps the
//   same code path on both engines.
//
// The two int4 constants below are the boundary and are fixed forever: they
// must never be changed or reused for anything else. They differ from the
// single-key advisory lock used by auth-event pruning (migrations 110/112)
// and from the demo-reset lock in seed-demo.mjs.
//
// Row locks taken later by individual mutations (user/site/invitation rows,
// retained from the per-path serialization work) stay as defense in depth:
// they must never be the *first* lock of an authority transaction, and the
// advisory lock always precedes them. External IO (mail delivery) stays
// outside the boundary — `withAuthMutation` only spans the transaction
// callback and never a network call.

export const AUTH_MUTATION_LOCK_NAMESPACE = 0x41555448; // 'AUTH' as int4
export const AUTH_MUTATION_LOCK_KEY = 0x4d555458; // 'MUTX' as int4

// The exact statement issued on PostgreSQL; tests match it to prove the
// boundary precedes every row lock.
export const AUTH_MUTATION_LOCK_SQL = 'SELECT pg_advisory_xact_lock(?, ?)';

export function withAuthMutation(db, run) {
  return db.transaction(async tx => {
    if (tx.kind === 'pg') {
      await tx.get(AUTH_MUTATION_LOCK_SQL, AUTH_MUTATION_LOCK_NAMESPACE, AUTH_MUTATION_LOCK_KEY);
    }
    return run(tx);
  });
}
