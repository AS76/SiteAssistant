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
// The only owner of a site is the last account able to administer it: such an
// account is reported as protected and never disabled by this procedure.
const soleSiteOwner = `EXISTS (SELECT 1 FROM site_members m
  WHERE m.user_id = u.id AND m.role = 'owner'
    AND NOT EXISTS (SELECT 1 FROM site_members other
      WHERE other.site_id = m.site_id AND other.role = 'owner' AND other.user_id <> u.id))`;
const inactiveDemoAccounts = `FROM users u
  WHERE u.demo_sandbox = TRUE AND u.disabled_at IS NULL AND ${demoActivity} < ?`;
const disabledDemoAccounts = `FROM users u
  WHERE u.demo_sandbox = TRUE AND u.disabled_at IS NOT NULL AND u.disabled_at < ?`;

export async function planRetention(db, { now = new Date(), policy = DEFAULT_RETENTION } = {}) {
  const sessionCutoff = isoBefore(now, policy.expiredSessionsDays);
  const authCutoff = isoBefore(now, policy.authEventsDays);
  const signupCutoff = isoBefore(now, policy.signupRequestsDays);
  const invitationCutoff = isoBefore(now, policy.expiredInvitationsDays);
  const pendingSignupCutoff = isoBefore(now, policy.pendingSignupRequestsDays);
  const demoInactivityCutoff = isoBefore(now, policy.demoAccountInactiveDays);
  const demoDeletionCutoff = isoBefore(now, policy.demoAccountDeletionGraceDays);
  // One row per inactive demo account, with the sole-owner flag computed in SQL so
  // plan and apply cannot drift apart on the definition of "protected".
  const inactiveDemo = await db.all(`SELECT u.id, ${soleSiteOwner} AS sole_owner ${inactiveDemoAccounts}`,
    demoInactivityCutoff);
  const protectedDemo = inactiveDemo.filter(row => Boolean(row.sole_owner)).length;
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
    demoAccountsToDisable: inactiveDemo.length - protectedDemo,
    demoAccountsProtected: protectedDemo,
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
    // candidate rule is re-applied here, so a protected sole owner cannot be
    // disabled even if membership changed after the plan was computed.
    const disabled = (await tx.all(`UPDATE users AS u SET disabled_at = ?
      WHERE u.demo_sandbox = TRUE AND u.disabled_at IS NULL AND ${demoActivity} < ?
        AND NOT ${soleSiteOwner}
      RETURNING id`, at, cutoffs.demoAccountInactivity)).map(row => row.id);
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
