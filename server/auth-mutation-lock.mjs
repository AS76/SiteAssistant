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
//   (`pg_advisory_xact_lock(namespace, hashtext(current_schema()))`).
//   PostgreSQL releases it automatically on COMMIT and on ROLLBACK, so a
//   refused mutation (for example the LAST_OWNER guard) frees the boundary
//   even when it wrote nothing, and the next mutation always proceeds.
//   The key is the fixed int4 namespace plus a stable hash of the current
//   schema: every session working in an installation's schema contends on the
//   same boundary, while tests or tenants sharing one database but using
//   different schemas do not block each other.
// - SQLite: one connection serves every operation through a single queue, so
//   `SqliteStorage.transaction` already serializes every write globally.
//   The helper falls back to a plain `db.transaction` there and keeps the
//   same code path on both engines.
//
// The namespace constant below is part of the boundary and is fixed forever:
// it must never be changed or reused for anything else. The schema hash is
// computed by PostgreSQL in the same statement. Both differ from the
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

// The exact statement issued on PostgreSQL; tests match it to prove the
// boundary precedes every row lock. The second key is the stable hash of
// current_schema(), so the boundary is per schema/installation.
export const AUTH_MUTATION_LOCK_SQL =
  'SELECT pg_advisory_xact_lock(?::integer, hashtext(current_schema()))';

export function withAuthMutation(db, run) {
  return db.transaction(async tx => {
    if (tx.kind === 'pg') {
      await tx.get(AUTH_MUTATION_LOCK_SQL, AUTH_MUTATION_LOCK_NAMESPACE);
    }
    return run(tx);
  });
}
