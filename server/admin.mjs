import { randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { closeDb, openDb } from './db.mjs';
import { withAuthMutation } from './auth-mutation-lock.mjs';
import { demoteDemoOwners } from './demo-sandbox.mjs';
import { DEMO_ROLE, RepositoryError } from './repository.mjs';
import { normalizeEmail } from './signup.mjs';

export const INVITATION_PERMISSION = 'invitations.manage';

export async function canManageInvitations(db, userId) {
  // A disabled or restricted account loses the authority even when a
  // permission row is still active: deactivation revokes grants and restriction
  // only suspends access, but a stale row must never let either actor pass the
  // post-lock recheck.
  return Boolean(await db.get(`SELECT p.user_id FROM user_permissions p JOIN users u ON u.id = p.user_id
    WHERE p.user_id = ? AND p.permission = ? AND p.revoked_at IS NULL AND NOT u.demo_sandbox
      AND u.disabled_at IS NULL AND u.restricted_at IS NULL`, userId, INVITATION_PERMISSION));
}

export async function changePermission(db, action, permission, address) {
  if (!['grant', 'revoke'].includes(action) || permission !== INVITATION_PERMISSION) {
    throw new RepositoryError(400, 'Usage: npm run admin -- grant|revoke invitations.manage <email>', 'INVALID_COMMAND');
  }
  const email = normalizeEmail(address);
  const state = await withAuthMutation(db, async tx => {
    // Serialize grants and revocations for this user, including when no grant exists.
    const user = await tx.get('UPDATE users SET id = id WHERE lower(email) = ? RETURNING id, demo_sandbox', email);
    const at = new Date().toISOString();
    // A NULL grantor/audit actor identifies the trusted server CLI.
    if (!user) {
      await tx.run(`INSERT INTO auth_events (id, event, outcome, detail_json, created_at)
        VALUES (?, ?, 'failure', ?, ?)`, randomUUID(), `permission_${action}`,
      JSON.stringify({ permission, source: 'cli', code: 'USER_NOT_FOUND' }), at);
      return null;
    }
    if (action === 'grant' && user.demo_sandbox) {
      throw new RepositoryError(403, 'Demo accounts cannot manage invitations.', 'FORBIDDEN');
    }
    const result = action === 'grant'
      ? await tx.run(`INSERT INTO user_permissions (user_id, permission, granted_at) VALUES (?, ?, ?)
        ON CONFLICT (user_id, permission) WHERE revoked_at IS NULL DO NOTHING`, user.id, permission, at)
      : await tx.run(`UPDATE user_permissions SET revoked_at = ?
        WHERE user_id = ? AND permission = ? AND revoked_at IS NULL`, at, user.id, permission);
    const state = { user_id: user.id, permission, active: action === 'grant', changed: Boolean(result.rowCount) };
    await tx.run(`INSERT INTO auth_events (id, event, outcome, detail_json, created_at)
      VALUES (?, ?, 'success', ?, ?)`, randomUUID(), `permission_${action}`, JSON.stringify({ ...state, source: 'cli' }), at);
    return state;
  });
  if (!state) throw new RepositoryError(404, 'User not found.', 'USER_NOT_FOUND');
  return state;
}

// ---------------------------------------------------------------------------
// Account lifecycle: deactivation and explicit reactivation
// ---------------------------------------------------------------------------

// The reason travels into the audit detail, so it is bounded and flattened:
// at most 200 characters, newlines and repeated whitespace collapsed. The raw
// operator input is never written anywhere.
export const ACCOUNT_REASON_MAX_LENGTH = 200;

export function sanitizeAccountReason(reason) {
  const value = typeof reason === 'string'
    ? reason.replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim() : '';
  return value.slice(0, ACCOUNT_REASON_MAX_LENGTH) || null;
}

const rowCount = result => Number(result?.rowCount || 0);

// One audited, reversible transition per call. Audit policy: exactly one
// auth_events row per committed transition, `account.deactivate` or
// `account.reactivate`, outcome success, and one failure row with code
// `USER_NOT_FOUND` when the email names no account. An attempted transition
// that changes no state (deactivating an already disabled account, or
// reactivating an enabled one) reports `changed:false`, writes no event and
// touches nothing: the log records committed state changes and not-found
// attempts only, so a repeated command cannot flood it with no-op rows.
// LAST_OWNER and DEMO_ACCOUNT refusals abort the transaction and record no
// event: the site rows locked for the guard are released by the rollback and
// nothing is committed. The detail payload stays within
// {source, reason, changed, sites_revoked?, sessions_revoked?,
// credentials_removed?, memberships_removed?, grants_removed?}: never the
// email, tokens, credential ids or IP.
async function recordLifecycleEvent(tx, { user, event, outcome, detail, at }) {
  await tx.run(`INSERT INTO auth_events (id, user_id, event, outcome, detail_json, created_at)
    VALUES (?, ?, ?, ?, ?, ?)`, randomUUID(), user?.id ?? null, event, outcome,
  JSON.stringify(detail), at);
}

// Deactivation cuts off every credential and access path in one transaction:
// password login and sessions, passkeys, resets, permission and module grants,
// memberships, and pending invitations the account issued. The password hash is
// kept: reactivation restores the identity and nothing else.
export async function deactivateAccount(db, address, reason) {
  const email = normalizeEmail(address);
  const sanitized = sanitizeAccountReason(reason);
  const state = await withAuthMutation(db, async tx => {
    const at = new Date().toISOString();
    // Serialize against the target row, including when the email names no
    // account, so concurrent lifecycle commands cannot interleave.
    const user = await tx.get('UPDATE users SET id = id WHERE lower(email) = ? RETURNING id, demo_sandbox, disabled_at', email);
    if (!user) {
      await recordLifecycleEvent(tx, { event: 'account.deactivate', outcome: 'failure', at,
        detail: { source: 'cli', code: 'USER_NOT_FOUND' } });
      return null;
    }
    if (user.demo_sandbox) {
      throw new RepositoryError(403,
        'Demo accounts are managed by the demo retention policy, not by this command.', 'DEMO_ACCOUNT');
    }
    // Last enabled owner guard: every site where the target holds a live owner
    // membership and no other enabled owner exists. Ownership is never
    // transferred automatically.
    const strandedSites = () => tx.all(`SELECT s.code FROM site_members m
      JOIN sites s ON s.id = m.site_id
      WHERE m.user_id = ? AND m.role = 'owner' AND NOT EXISTS (
        SELECT 1 FROM site_members o JOIN users ou ON ou.id = o.user_id
        WHERE o.site_id = m.site_id AND o.role = 'owner' AND o.user_id <> m.user_id
          AND ou.disabled_at IS NULL AND ou.restricted_at IS NULL)`,
    user.id);
    const refuseLastOwner = async () => {
      const stranded = await strandedSites();
      if (stranded.length === 0) return;
      const sites = stranded.map(row => row.code).sort();
      const error = new RepositoryError(409,
        `Deactivation refused: the site would be left without an enabled owner (${sites.join(', ')}). Transfer ownership first.`,
      'LAST_OWNER');
      error.details = { sites };
      throw error;
    };
    // Lock pending invitations created by this account **before** acquiring
    // any site lock. `activateInvitation` takes the invitation lock first and
    // then the site lock; taking the locks in that same order here prevents
    // the cross-transaction cycle that would otherwise deadlock PostgreSQL
    // when a recipient is activating one of this operator's invitations.
    //
    // FOR UPDATE acquires the row locks without changing any data. The filter
    // matches exactly the set revoked later (used_at IS NULL AND revoked_at IS
    // NULL), so the lock set is minimal. SQLite uses the automatic write lock
    // it acquires at transaction begin, which already serialises the whole
    // transaction, so no explicit clause is needed there.
    if (tx.kind === 'pg') {
      await tx.all(`SELECT id FROM invitations
        WHERE created_by = ? AND used_at IS NULL AND revoked_at IS NULL
        ORDER BY id FOR UPDATE`, user.id);
    }
    // Fast-path refusal without locking any site row.
    await refuseLastOwner();
    // Close the concurrent last-owner race: two deactivations of the two
    // enabled owners of one site can both pass the guard above before either
    // commits, because each transaction locks only its own user row. Serialize
    // on the shared site rows first, in deterministic site-id order so
    // overlapping lock sets cannot deadlock, using the same row lock setMember
    // takes. On PostgreSQL a concurrent deactivation blocks on the site lock
    // until this transaction commits, so the recheck below reflects the first
    // transaction's committed changes instead of a stale snapshot.
    const ownerSites = await tx.all(`SELECT s.id FROM site_members m
      JOIN sites s ON s.id = m.site_id
      WHERE m.user_id = ? AND m.role = 'owner' ORDER BY s.id`, user.id);
    for (const site of ownerSites) {
      await tx.run('UPDATE sites SET id = id WHERE id = ?', site.id);
    }
    // Recheck the last-enabled-owner guard under the site lock(s), still
    // before `disabled_at` and before any membership/grant/session/credential
    // mutation.
    await refuseLastOwner();
    if (user.disabled_at) {
      // Idempotency: already disabled, nothing changes and nothing is touched.
      return { user_id: user.id, changed: false, disabled_at: user.disabled_at };
    }
    await tx.run('UPDATE users SET disabled_at = ? WHERE id = ?', at, user.id);
    const sessionsRevoked = rowCount(await tx.run(
      'UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL', at, user.id));
    await tx.run('DELETE FROM password_resets WHERE user_id = ?', user.id);
    const credentialsRemoved = rowCount(await tx.run(
      'DELETE FROM webauthn_credentials WHERE user_id = ?', user.id))
      + rowCount(await tx.run('DELETE FROM webauthn_challenges WHERE user_id = ?', user.id));
    const grantsRemoved = rowCount(await tx.run(
      'UPDATE user_permissions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL', at, user.id))
      + rowCount(await tx.run('DELETE FROM member_module_access WHERE user_id = ?', user.id));
    const sitesRevoked = Number((await tx.get(
      'SELECT COUNT(DISTINCT site_id) AS total FROM site_members WHERE user_id = ?', user.id)).total);
    const membershipsRemoved = rowCount(await tx.run('DELETE FROM site_members WHERE user_id = ?', user.id));
    // Pending invitations issued by the target only: used or already revoked
    // invitations are history and stay untouched.
    const invitationsRevoked = rowCount(await tx.run(
      'UPDATE invitations SET revoked_at = ? WHERE created_by = ? AND used_at IS NULL AND revoked_at IS NULL',
    at, user.id));
    const counts = {
      sites_revoked: sitesRevoked,
      sessions_revoked: sessionsRevoked,
      credentials_removed: credentialsRemoved,
      memberships_removed: membershipsRemoved,
      grants_removed: grantsRemoved,
    };
    await recordLifecycleEvent(tx, {
      user, event: 'account.deactivate', outcome: 'success', at,
      detail: { source: 'cli', ...(sanitized ? { reason: sanitized } : {}), changed: true, ...counts },
    });
    return { user_id: user.id, changed: true, disabled_at: at, ...counts, invitations_revoked: invitationsRevoked };
  });
  if (!state) throw new RepositoryError(404, 'User not found.', 'USER_NOT_FOUND');
  return state;
}

// Reactivation clears `disabled_at` only. It must not — and does not —
// recreate sessions, passkeys, resets, memberships, module grants or
// permissions: the identity returns, the access does not.
export async function reactivateAccount(db, address, reason) {
  const email = normalizeEmail(address);
  const sanitized = sanitizeAccountReason(reason);
  const state = await withAuthMutation(db, async tx => {
    const at = new Date().toISOString();
    const user = await tx.get('UPDATE users SET id = id WHERE lower(email) = ? RETURNING id, demo_sandbox, disabled_at', email);
    if (!user) {
      await recordLifecycleEvent(tx, { event: 'account.reactivate', outcome: 'failure', at,
        detail: { source: 'cli', code: 'USER_NOT_FOUND' } });
      return null;
    }
    if (user.demo_sandbox) {
      throw new RepositoryError(403,
        'Demo accounts are managed by the demo retention policy, not by this command.', 'DEMO_ACCOUNT');
    }
    if (!user.disabled_at) {
      // Idempotency: already enabled, nothing changes and nothing is touched.
      return { user_id: user.id, changed: false, disabled_at: null };
    }
    await tx.run('UPDATE users SET disabled_at = NULL WHERE id = ?', user.id);
    await recordLifecycleEvent(tx, {
      user, event: 'account.reactivate', outcome: 'success', at,
      detail: { source: 'cli', ...(sanitized ? { reason: sanitized } : {}), changed: true },
    });
    return { user_id: user.id, changed: true, disabled_at: null };
  });
  if (!state) throw new RepositoryError(404, 'User not found.', 'USER_NOT_FOUND');
  return state;
}

// Restriction is a reversible account-level marker, separate from deactivation
// and from erasure. Restricting cuts off login (password and passkey) and
// existing sessions and deletes pending password resets, while preserving the
// password hash, passkeys, memberships, module grants/permissions, business
// rows and attachments. A restricted account is not an active site owner: the
// last-active-owner guard counts only accounts with both disabled_at and
// restricted_at NULL.
//
// Audit policy mirrors deactivation: exactly one success event per committed
// transition (`account.restrict` / `account.unrestrict`) and one failure event
// with code `USER_NOT_FOUND` for an unknown email. No-op repetitions return
// `changed:false`, write no event and touch nothing. DEMO_ACCOUNT and
// LAST_OWNER refusals abort the transaction and record no event. The success
// detail stays bounded to {source, reason, changed, sessions_revoked,
// password_resets_removed}: never email, tokens or credential ids.
export async function restrictAccount(db, address, reason) {
  const email = normalizeEmail(address);
  const sanitized = sanitizeAccountReason(reason);
  if (!sanitized) {
    throw new RepositoryError(400, 'A reason is required to restrict an account.', 'REASON_REQUIRED');
  }
  const state = await withAuthMutation(db, async tx => {
    const at = new Date().toISOString();
    const user = await tx.get(`UPDATE users SET id = id WHERE lower(email) = ?
      RETURNING id, demo_sandbox, disabled_at, restricted_at`, email);
    if (!user) {
      await recordLifecycleEvent(tx, { event: 'account.restrict', outcome: 'failure', at,
        detail: { source: 'cli', code: 'USER_NOT_FOUND' } });
      return null;
    }
    if (user.demo_sandbox) {
      throw new RepositoryError(403,
        'Demo accounts are managed by the demo retention policy, not by this command.', 'DEMO_ACCOUNT');
    }
    if (user.restricted_at) {
      // Idempotency: already restricted, nothing changes and nothing is touched.
      // Checked before the owner guard so a repeat cannot fail or acquire locks.
      return { user_id: user.id, changed: false, restricted_at: user.restricted_at };
    }
    // Last active owner guard: every site where the target is an active owner
    // (not disabled, not restricted) and no other active owner exists. An
    // already disabled target is not an active owner, so restricting it cannot
    // strand a site.
    const strandedSites = () => tx.all(`SELECT s.code FROM site_members m
      JOIN sites s ON s.id = m.site_id
      JOIN users tu ON tu.id = m.user_id
      WHERE m.user_id = ? AND m.role = 'owner'
        AND tu.disabled_at IS NULL AND tu.restricted_at IS NULL
        AND NOT EXISTS (
        SELECT 1 FROM site_members o JOIN users ou ON ou.id = o.user_id
        WHERE o.site_id = m.site_id AND o.role = 'owner' AND o.user_id <> m.user_id
          AND ou.disabled_at IS NULL AND ou.restricted_at IS NULL)`,
    user.id);
    const refuseLastOwner = async () => {
      const stranded = await strandedSites();
      if (stranded.length === 0) return;
      const sites = stranded.map(row => row.code).sort();
      const error = new RepositoryError(409,
        `Restriction refused: the site would be left without an active owner (${sites.join(', ')}). Transfer ownership first.`,
      'LAST_OWNER');
      error.details = { sites };
      throw error;
    };
    // Fast-path refusal without locking any site row.
    await refuseLastOwner();
    // Close the concurrent last-owner race with the same deterministic site-row
    // lock protocol deactivateAccount uses: lock every owned site in site-id
    // order, then recheck under the lock before mutating the account.
    const ownerSites = await tx.all(`SELECT s.id FROM site_members m
      JOIN sites s ON s.id = m.site_id
      WHERE m.user_id = ? AND m.role = 'owner' ORDER BY s.id`, user.id);
    for (const site of ownerSites) {
      await tx.run('UPDATE sites SET id = id WHERE id = ?', site.id);
    }
    await refuseLastOwner();
    await tx.run('UPDATE users SET restricted_at = ?, restriction_reason = ? WHERE id = ?',
      at, sanitized, user.id);
    const sessionsRevoked = rowCount(await tx.run(
      'UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL', at, user.id));
    const passwordResetsRemoved = rowCount(await tx.run(
      'DELETE FROM password_resets WHERE user_id = ?', user.id));
    await recordLifecycleEvent(tx, {
      user, event: 'account.restrict', outcome: 'success', at,
      detail: {
        source: 'cli', reason: sanitized, changed: true,
        sessions_revoked: sessionsRevoked, password_resets_removed: passwordResetsRemoved,
      },
    });
    return { user_id: user.id, changed: true, restricted_at: at, sessions_revoked: sessionsRevoked,
      password_resets_removed: passwordResetsRemoved };
  });
  if (!state) throw new RepositoryError(404, 'User not found.', 'USER_NOT_FOUND');
  return state;
}

// Unrestriction clears the marker and reason only. It never recreates sessions,
// resets or grants: preserved memberships, grants and passkeys become usable
// again, while the revoked sessions stay invalid.
export async function unrestrictAccount(db, address, reason) {
  const email = normalizeEmail(address);
  const sanitized = sanitizeAccountReason(reason);
  if (!sanitized) {
    throw new RepositoryError(400, 'A reason is required to unrestrict an account.', 'REASON_REQUIRED');
  }
  const state = await withAuthMutation(db, async tx => {
    const at = new Date().toISOString();
    const user = await tx.get(`UPDATE users SET id = id WHERE lower(email) = ?
      RETURNING id, demo_sandbox, restricted_at`, email);
    if (!user) {
      await recordLifecycleEvent(tx, { event: 'account.unrestrict', outcome: 'failure', at,
        detail: { source: 'cli', code: 'USER_NOT_FOUND' } });
      return null;
    }
    if (user.demo_sandbox) {
      throw new RepositoryError(403,
        'Demo accounts are managed by the demo retention policy, not by this command.', 'DEMO_ACCOUNT');
    }
    if (!user.restricted_at) {
      // Idempotency: already unrestricted, nothing changes and nothing is touched.
      return { user_id: user.id, changed: false, restricted_at: null };
    }
    await tx.run('UPDATE users SET restricted_at = NULL, restriction_reason = NULL WHERE id = ?', user.id);
    await recordLifecycleEvent(tx, {
      user, event: 'account.unrestrict', outcome: 'success', at,
      detail: { source: 'cli', reason: sanitized, changed: true },
    });
    return { user_id: user.id, changed: true, restricted_at: null };
  });
  if (!state) throw new RepositoryError(404, 'User not found.', 'USER_NOT_FOUND');
  return state;
}

export async function markDemoSite(db, code) {
  // Outside the auth-mutation boundary on purpose: a single-row demo
  // classification write that grants nothing. It never creates, revokes or
  // downgrades membership, roles, modules, permissions or account state, and
  // any interleaving with an authority mutation yields a valid serial
  // outcome (it can only make the demo checks in assignDemoUser pass).
  const site = await db.get('UPDATE sites SET demo_sandbox = TRUE WHERE code = ? RETURNING id', code);
  if (!site) throw new RepositoryError(404, 'Site code does not exist.', 'SITE_NOT_FOUND');
  return { site_id: site.id, demo_sandbox: true };
}

export async function assignDemoUser(db, address, siteCode) {
  const email = normalizeEmail(address);
  return withAuthMutation(db, async tx => {
    const user = await tx.get('UPDATE users SET demo_sandbox = TRUE WHERE lower(email) = ? RETURNING id', email);
    if (!user) throw new RepositoryError(404, 'User not found.', 'USER_NOT_FOUND');
    if (siteCode !== undefined) {
      const site = await tx.get('SELECT id FROM sites WHERE code = ? AND demo_sandbox', siteCode);
      if (!site) throw new RepositoryError(400, 'The demo_user role requires a sandbox site.', 'DEMO_SCOPE_INVALID');
      await tx.run(`INSERT INTO site_members (site_id, user_id, role) VALUES (?, ?, ?)
        ON CONFLICT (site_id, user_id) DO UPDATE SET role = excluded.role`, site.id, user.id, DEMO_ROLE);
    } else if (!await tx.get(`SELECT s.id FROM sites s JOIN site_members m ON m.site_id = s.id
      WHERE m.user_id = ? AND s.demo_sandbox AND m.role IN ('owner', 'demo_user') LIMIT 1`, user.id)) {
      throw new RepositoryError(400, 'An owner or demo membership in the sandbox, or a sandbox site code, is required.', 'DEMO_SCOPE_INVALID');
    }
    await demoteDemoOwners(tx, user.id);
    return { user_id: user.id, role: DEMO_ROLE };
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  let db;
  try {
    const [action, ...args] = process.argv.slice(2);
    let run;
    if (['grant', 'revoke'].includes(action) && args.length === 2) run = db => changePermission(db, action, ...args);
    if (action === 'demo-site' && args.length === 1) run = db => markDemoSite(db, ...args);
    if (action === 'demo-user' && [1, 2].includes(args.length)) run = db => assignDemoUser(db, ...args);
    if (['deactivate', 'reactivate'].includes(action) && args.length >= 1) {
      const [address, ...rest] = args;
      run = db => (action === 'deactivate' ? deactivateAccount : reactivateAccount)(db, address, rest.join(' '));
    }
    if (['restrict', 'unrestrict'].includes(action) && args.length >= 2) {
      const [address, ...rest] = args;
      run = db => (action === 'restrict' ? restrictAccount : unrestrictAccount)(db, address, rest.join(' '));
    }
    if (!run) throw new RepositoryError(400,
      'Usage: npm run admin -- grant|revoke invitations.manage <email> | demo-site <site-code> | demo-user <email> [site-code] | deactivate <email> [reason] | reactivate <email> [reason] | restrict <email> <reason> | unrestrict <email> <reason>',
      'INVALID_COMMAND');
    db = await openDb();
    console.log(JSON.stringify(await run(db)));
  } catch (error) {
    console.error(error instanceof RepositoryError ? error.message : 'Administrative command failed.');
    process.exitCode = 1;
  } finally {
    if (db) await closeDb(db).catch(() => { console.error('Unable to close database.'); process.exitCode = 1; });
  }
}
