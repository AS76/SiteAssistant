import { RepositoryError } from './repository.mjs';

export const DEFAULT_RETENTION = Object.freeze({
  expiredSessionsDays: 30,
  authEventsDays: 90,
  signupRequestsDays: 30,
  expiredInvitationsDays: 7,
  pendingSignupRequestsDays: 7,
  demoAccountInactiveDays: 30,
  demoAccountDeletionGraceDays: 60,
});

const positive = (value, fallback) => {
  const number = Number(value);
  return Number.isInteger(number) && number > 0 ? number : fallback;
};

export function retentionPolicy(env = process.env) {
  return {
    expiredSessionsDays: positive(env.RETENTION_EXPIRED_SESSIONS_DAYS, DEFAULT_RETENTION.expiredSessionsDays),
    authEventsDays: positive(env.RETENTION_AUTH_EVENTS_DAYS, DEFAULT_RETENTION.authEventsDays),
    signupRequestsDays: positive(env.RETENTION_SIGNUP_REQUESTS_DAYS, DEFAULT_RETENTION.signupRequestsDays),
    expiredInvitationsDays: positive(env.RETENTION_EXPIRED_INVITATIONS_DAYS, DEFAULT_RETENTION.expiredInvitationsDays),
    pendingSignupRequestsDays: positive(env.RETENTION_PENDING_SIGNUP_REQUESTS_DAYS, DEFAULT_RETENTION.pendingSignupRequestsDays),
    demoAccountInactiveDays: positive(env.RETENTION_DEMO_ACCOUNT_INACTIVE_DAYS, DEFAULT_RETENTION.demoAccountInactiveDays),
    demoAccountDeletionGraceDays: positive(env.RETENTION_DEMO_ACCOUNT_DELETION_GRACE_DAYS,
      DEFAULT_RETENTION.demoAccountDeletionGraceDays),
  };
}

const isoBefore = (now, days) => new Date(now.getTime() - days * 24 * 60 * 60 * 1000).toISOString();

const expiredSessions = `WHERE (revoked_at IS NOT NULL AND revoked_at < ?)
  OR (revoked_at IS NULL AND expires_at < ?)`;
// An invitation that was actually used, or that an administrator revoked, is
// history rather than an abandoned row. `acceptance_state` must not appear here:
// migration 085 defines 'accepted' as the mail transport accepting the message,
// not the invitee accepting it, so nearly every sent invitation carries it and
// using it would make this rule a no-op in production.
const expiredInvitations = `WHERE expires_at < ? AND used_at IS NULL AND revoked_at IS NULL`;
const closedSignupRequests = "WHERE status <> 'pending' AND decided_at IS NOT NULL AND decided_at < ?";
const pendingSignupRequests = "WHERE status = 'pending' AND requested_at < ?";

// The demo marker is the `users.demo_sandbox` column, never a guess on the email.
// Activity is the most recent successful login: SESSION_TTL is 7 days and sessions
// do not slide, so an account actually in use logs in at least every 7 days and a
// 30-day window is conservative. An account that never logged in is anchored on
// its creation time.
const demoActivity = `COALESCE((SELECT MAX(login.created_at) FROM auth_events login
  WHERE login.user_id = u.id AND login.event = 'login.success'), u.created_at)`;
const disabledDemoAccounts = `FROM users u
  WHERE u.demo_sandbox = TRUE AND u.disabled_at IS NOT NULL AND u.disabled_at < ?`;

// A site must never be left without an enabled owner, and "the only owner" is the
// wrong test for that: two inactive owners would each see the other and both get
// disabled. The correct question is whether an owner would remain enabled *after*
// this run. An account is protected when it owns a site where every other owner
// would also be disabled here, or is already disabled.
// The rule is computed once and used both to plan and, inside the transaction, to
// apply, so the two cannot drift apart or race a membership change.
async function demoDisablePlan(executor, cutoff) {
  const demoAccounts = await executor.all(`SELECT u.id, ${demoActivity} AS last_activity
    FROM users u WHERE u.demo_sandbox = TRUE AND u.disabled_at IS NULL`);
  const stale = new Set(demoAccounts.filter(row => String(row.last_activity) < String(cutoff)).map(row => row.id));
  if (stale.size === 0) return { disable: [], protected: [] };
  const owners = await executor.all(`SELECT m.site_id, m.user_id FROM site_members m
    JOIN users o ON o.id = m.user_id WHERE m.role = 'owner' AND o.disabled_at IS NULL`);
  const survivingBySite = new Map();
  for (const row of owners) {
    if (stale.has(row.user_id)) continue;
    if (!survivingBySite.has(row.site_id)) survivingBySite.set(row.site_id, new Set());
    survivingBySite.get(row.site_id).add(row.user_id);
  }
  const protectedIds = new Set();
  for (const row of owners) {
    if (!stale.has(row.user_id)) continue;
    const survivors = survivingBySite.get(row.site_id);
    if (!survivors || survivors.size === 0) protectedIds.add(row.user_id);
  }
  return {
    disable: [...stale].filter(id => !protectedIds.has(id)),
    protected: [...protectedIds],
  };
}

export async function planRetention(db, { now = new Date(), policy = DEFAULT_RETENTION } = {}) {
  const sessionCutoff = isoBefore(now, policy.expiredSessionsDays);
  const authCutoff = isoBefore(now, policy.authEventsDays);
  const signupCutoff = isoBefore(now, policy.signupRequestsDays);
  const invitationCutoff = isoBefore(now, policy.expiredInvitationsDays);
  const pendingSignupCutoff = isoBefore(now, policy.pendingSignupRequestsDays);
  const demoInactivityCutoff = isoBefore(now, policy.demoAccountInactiveDays);
  const demoDeletionCutoff = isoBefore(now, policy.demoAccountDeletionGraceDays);
  const demoPlan = await demoDisablePlan(db, demoInactivityCutoff);
  const counts = {
    expiredSessions: Number((await db.get(`SELECT COUNT(*) AS total FROM sessions ${expiredSessions}`,
      sessionCutoff, sessionCutoff)).total),
    authEvents: Number((await db.get('SELECT COUNT(*) AS total FROM auth_events WHERE created_at < ?', authCutoff)).total),
    closedSignupRequests: Number((await db.get(`SELECT COUNT(*) AS total FROM signup_requests ${closedSignupRequests}`,
      signupCutoff)).total),
    expiredInvitations: Number((await db.get(`SELECT COUNT(*) AS total FROM invitations ${expiredInvitations}`,
      invitationCutoff)).total),
    pendingSignupRequests: Number((await db.get(`SELECT COUNT(*) AS total FROM signup_requests ${pendingSignupRequests}`,
      pendingSignupCutoff)).total),
    demoAccountsToDisable: demoPlan.disable.length,
    demoAccountsProtected: demoPlan.protected.length,
    demoAccountsPendingDeletion: Number((await db.get(`SELECT COUNT(*) AS total ${disabledDemoAccounts}`,
      demoDeletionCutoff)).total),
  };
  return {
    policy,
    cutoffs: {
      sessions: sessionCutoff,
      authEvents: authCutoff,
      signupRequests: signupCutoff,
      invitations: invitationCutoff,
      pendingSignupRequests: pendingSignupCutoff,
      demoAccountInactivity: demoInactivityCutoff,
      demoAccountDeletion: demoDeletionCutoff,
    },
    counts,
    // auth_events is protected by an append-only trigger in both drivers.
    // Retention for this table requires an explicit schema/security decision.
    blocked: {
      authEvents: 'append-only trigger; no deletion in this procedure',
      demoAccountDeletion: 'count only; no deletion in this procedure',
    },
  };
}

export async function applyRetention(db, plan, { apply = false, now = new Date() } = {}) {
  if (!apply) return { ...plan, applied: false };
  const { cutoffs } = plan;
  const at = now.toISOString();
  const applied = await db.transaction(async tx => {
    const sessions = Number((await tx.run(`DELETE FROM sessions ${expiredSessions}`,
      cutoffs.sessions, cutoffs.sessions)).rowCount || 0);
    const invitations = Number((await tx.run(`DELETE FROM invitations ${expiredInvitations}`,
      cutoffs.invitations)).rowCount || 0);
    // Never bypass append-only auth_events from a retention job.
    const authEvents = 0;
    const closed = Number((await tx.run(`DELETE FROM signup_requests ${closedSignupRequests}`,
      cutoffs.signupRequests)).rowCount || 0);
    const pending = Number((await tx.run(`DELETE FROM signup_requests ${pendingSignupRequests}`,
      cutoffs.pendingSignupRequests)).rowCount || 0);
    // Disabling an account and revoking its sessions is one unit of work: the same
    // transaction either keeps the account usable or cuts it off entirely. The
    // candidate rule is recomputed here, so an owner who would leave a site without
    // an enabled administrator cannot be disabled even if membership changed after
    // the plan was computed.
    const demoPlan = await demoDisablePlan(tx, cutoffs.demoAccountInactivity);
    const disabled = demoPlan.disable.length === 0 ? [] : (await tx.all(
      `UPDATE users SET disabled_at = ? WHERE id IN (${demoPlan.disable.map(() => '?').join(', ')})
        AND demo_sandbox = TRUE AND disabled_at IS NULL RETURNING id`,
      at, ...demoPlan.disable)).map(row => row.id);
    const revoked = disabled.length === 0 ? 0 : Number((await tx.run(`UPDATE sessions SET revoked_at = ?
      WHERE revoked_at IS NULL AND user_id IN (${disabled.map(() => '?').join(', ')})`,
    at, ...disabled)).rowCount || 0);
    return {
      deleted: {
        expiredSessions: sessions,
        authEvents,
        closedSignupRequests: closed,
        expiredInvitations: invitations,
        pendingSignupRequests: pending,
      },
      deactivated: { accounts: disabled.length, sessionsRevoked: revoked },
    };
  });
  return { ...plan, applied: true, ...applied };
}

export function parseRetentionArgs(argv = []) {
  const apply = argv.includes('--apply');
  if (apply && !argv.includes('--confirm')) {
    throw new RepositoryError(400, 'Refusing to delete data without --confirm.', 'CONFIRMATION_REQUIRED');
  }
  return { apply };
}

export function printRetention(result) {
  console.log(JSON.stringify({
    applied: Boolean(result.applied),
    policy: result.policy,
    cutoffs: result.cutoffs,
    counts: result.counts,
    deleted: result.deleted || null,
    deactivated: result.deactivated || null,
    blocked: result.blocked || null,
  }));
}
