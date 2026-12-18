import { randomUUID } from 'node:crypto';
import { RepositoryError } from './repository.mjs';
import { withAuthMutation } from './auth-mutation-lock.mjs';

export const DEFAULT_RETENTION = Object.freeze({
  expiredSessionsDays: 30,
  authEventsDays: 90,
  auditEventsDays: 365,
  assistantUsageDays: 90,
  signupRequestsDays: 30,
  expiredInvitationsDays: 30,
  pendingSignupRequestsDays: 7,
  demoAccountInactiveDays: 30,
  demoAccountDeletionGraceDays: 60,
  maxExpiredSessions: 10000,
  maxExpiredWebauthnChallenges: 10000,
  maxAuthEvents: 100000,
  maxAuditEvents: 10000,
  maxAssistantUsage: 10000,
  maxSignupRequests: 5000,
  maxExpiredInvitations: 5000,
  maxAccountDisables: 100,
});

// The trigger-level floor in migration 109. Even a caller that writes the
// retention window by hand cannot prune an event newer than this.
export const AUTH_EVENTS_MIN_AGE_DAYS = 30;

const positive = (value, fallback) => {
  const number = Number(value);
  return Number.isInteger(number) && number > 0 ? number : fallback;
};

export function retentionPolicy(env = process.env) {
  return {
    expiredSessionsDays: positive(env.RETENTION_EXPIRED_SESSIONS_DAYS, DEFAULT_RETENTION.expiredSessionsDays),
    authEventsDays: positive(env.RETENTION_AUTH_EVENTS_DAYS, DEFAULT_RETENTION.authEventsDays),
    auditEventsDays: positive(env.RETENTION_AUDIT_EVENTS_DAYS, DEFAULT_RETENTION.auditEventsDays),
    assistantUsageDays: positive(env.RETENTION_ASSISTANT_USAGE_DAYS, DEFAULT_RETENTION.assistantUsageDays),
    signupRequestsDays: positive(env.RETENTION_SIGNUP_REQUESTS_DAYS, DEFAULT_RETENTION.signupRequestsDays),
    expiredInvitationsDays: positive(env.RETENTION_EXPIRED_INVITATIONS_DAYS, DEFAULT_RETENTION.expiredInvitationsDays),
    pendingSignupRequestsDays: positive(env.RETENTION_PENDING_SIGNUP_REQUESTS_DAYS, DEFAULT_RETENTION.pendingSignupRequestsDays),
    demoAccountInactiveDays: positive(env.RETENTION_DEMO_ACCOUNT_INACTIVE_DAYS, DEFAULT_RETENTION.demoAccountInactiveDays),
    demoAccountDeletionGraceDays: positive(env.RETENTION_DEMO_ACCOUNT_DELETION_GRACE_DAYS,
      DEFAULT_RETENTION.demoAccountDeletionGraceDays),
    maxExpiredSessions: positive(env.RETENTION_MAX_SESSIONS, DEFAULT_RETENTION.maxExpiredSessions),
    maxExpiredWebauthnChallenges: positive(env.RETENTION_MAX_EXPIRED_WEBAUTHN_CHALLENGES,
      DEFAULT_RETENTION.maxExpiredWebauthnChallenges),
    maxAuthEvents: positive(env.RETENTION_MAX_AUTH_EVENTS, DEFAULT_RETENTION.maxAuthEvents),
    maxAuditEvents: positive(env.RETENTION_MAX_AUDIT_EVENTS, DEFAULT_RETENTION.maxAuditEvents),
    maxAssistantUsage: positive(env.RETENTION_MAX_ASSISTANT_USAGE, DEFAULT_RETENTION.maxAssistantUsage),
    maxSignupRequests: positive(env.RETENTION_MAX_SIGNUP_REQUESTS, DEFAULT_RETENTION.maxSignupRequests),
    maxExpiredInvitations: positive(env.RETENTION_MAX_INVITATIONS, DEFAULT_RETENTION.maxExpiredInvitations),
    maxAccountDisables: positive(env.RETENTION_MAX_ACCOUNT_DISABLES, DEFAULT_RETENTION.maxAccountDisables),
  };
}

const isoBefore = (now, days) => new Date(now.getTime() - days * 24 * 60 * 60 * 1000).toISOString();

const expiredSessions = `WHERE (revoked_at IS NOT NULL AND revoked_at < ?)
  OR (revoked_at IS NULL AND expires_at < ?)`;
// A WebAuthn challenge is already unusable at its expiry boundary: the consume
// path requires `expires_at > now`, so both used and unused rows are eligible
// once `expires_at <= now`. The same predicate is shared by plan, apply recount
// and DELETE.
const expiredWebauthnChallenges = 'WHERE expires_at <= ?';
// An invitation that was actually used, or that an administrator revoked, is
// history rather than an abandoned row. `acceptance_state` must not appear here:
// migration 085 defines 'accepted' as the mail transport accepting the message,
// not the invitee accepting it, so nearly every sent invitation carries it and
// using it would make this rule a no-op in production.
const expiredInvitations = `WHERE expires_at < ? AND used_at IS NULL AND revoked_at IS NULL`;
const closedSignupRequests = "WHERE status <> 'pending' AND decided_at IS NOT NULL AND decided_at < ?";
const pendingSignupRequests = "WHERE status = 'pending' AND requested_at < ?";

// The demo marker is the `users.demo_sandbox` column, never a guess on the email.
// Activity here is the most recent successful login. Absolute SESSION_TTL is 7 days
// and never slides; the 12-hour inactivity requirement is about activity, not
// necessarily a new login. An account actually in use therefore signs in at least
// every 7 days, making a 30-day demo inactivity window conservative. An account
// that never logged in is anchored on its creation time.
const demoActivity = `COALESCE((SELECT MAX(login.created_at) FROM auth_events login
  WHERE login.user_id = u.id AND login.event = 'login.success'), u.created_at)`;
const disabledDemoAccounts = `FROM users u
  WHERE u.demo_sandbox = TRUE AND u.disabled_at IS NOT NULL AND u.disabled_at < ?`;

const openHold = `NOT EXISTS (
  SELECT 1 FROM auth_event_investigations i
   WHERE i.auth_event_id = auth_events.id AND i.closed_at IS NULL
)`;
// Unresolved object-deletion records are the durable proof that an object
// cleanup still failed, and they must survive pruning at any age: the retry
// path (retryObjectDeletions) resolves its target through this exact event.
// The exclusion is applied to every pruning query, never as a separate
// exception class, so the dry-run plan and the applied DELETE cannot drift.
const pruningEligible = `event <> 'account.erasure_objects_pending' AND ${openHold}`;
const authEventsOlderThan = `FROM auth_events WHERE created_at < ? AND ${pruningEligible}`;
const heldAuthEvents = `FROM auth_events a
  JOIN auth_event_investigations i ON i.auth_event_id = a.id
  WHERE a.created_at < ? AND a.event <> 'account.erasure_objects_pending' AND i.closed_at IS NULL`;

const HOLD_CATEGORIES = new Set(['audit_events', 'assistant_usage']);
const HOLD_TEXT_LIMITS = Object.freeze({ reason: 2000, legalBasis: 2000, owner: 320, revocationReason: 2000 });

const holdError = (message, code = 'RETENTION_HOLD_INVALID', status = 400) => {
  throw new RepositoryError(status, message, code);
};

const holdText = (value, field, limit) => {
  if (typeof value !== 'string' || value.trim().length === 0 || value.length > limit) {
    holdError(`${field} is required and must not exceed ${limit} characters.`);
  }
  return value.trim();
};

const holdDate = (value, field) => {
  if (!(value instanceof Date) && typeof value !== 'string') holdError(`${field} must be a valid date.`);
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) holdError(`${field} must be a valid date.`);
  return date;
};

export async function createRetentionHold(db, input = {}) {
  const {
    category, siteId = null, reason, legalBasis, owner, reviewAt, expiresAt, now = new Date(),
  } = input;
  if (!HOLD_CATEGORIES.has(category)) holdError('Unknown retention hold category.');
  const text = {
    reason: holdText(reason, 'reason', HOLD_TEXT_LIMITS.reason),
    legalBasis: holdText(legalBasis, 'legalBasis', HOLD_TEXT_LIMITS.legalBasis),
    owner: holdText(owner, 'owner', HOLD_TEXT_LIMITS.owner),
  };
  if (siteId !== null && (typeof siteId !== 'string' || siteId.trim().length === 0)) {
    holdError('siteId must be null or a non-empty site identifier.');
  }
  const scopedSite = siteId === null ? null : siteId.trim();
  if (scopedSite !== null) {
    let site;
    try {
      site = await db.get('SELECT id FROM sites WHERE id = ?', scopedSite);
    } catch (error) {
      if (error.code !== '22P02') throw error;
    }
    if (!site) holdError('The retention hold site does not exist.', 'RETENTION_HOLD_SITE_NOT_FOUND', 404);
  }
  const created = holdDate(now, 'now');
  const review = holdDate(reviewAt, 'reviewAt');
  const expires = holdDate(expiresAt, 'expiresAt');
  if (expires <= created) holdError('expiresAt must be later than now.');
  if (review < created) holdError('reviewAt must not be earlier than now.');
  if (review > expires) holdError('reviewAt must not be later than expiresAt.');

  const id = randomUUID();
  const createdAt = created.toISOString();
  const reviewAtIso = review.toISOString();
  const expiresAtIso = expires.toISOString();
  await db.run(`INSERT INTO retention_legal_holds
    (id, category, site_id, reason, legal_basis, owner, review_at, expires_at, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  id, category, scopedSite, text.reason, text.legalBasis, text.owner, reviewAtIso, expiresAtIso, createdAt);
  return {
    id, category, siteId: scopedSite, ...text, reviewAt: reviewAtIso, expiresAt: expiresAtIso,
    createdAt, revokedAt: null,
  };
}

export async function revokeRetentionHold(db, id, input = {}) {
  if (typeof id !== 'string' || id.trim().length === 0) holdError('A retention hold id is required.');
  const reason = holdText(input.reason, 'revocation reason', HOLD_TEXT_LIMITS.revocationReason);
  const revokedAt = holdDate(input.now ?? new Date(), 'now').toISOString();
  return db.transaction(async tx => {
    let hold;
    try {
      hold = await tx.get('SELECT revoked_at FROM retention_legal_holds WHERE id = ?', id);
    } catch (error) {
      if (error.code !== '22P02') throw error;
    }
    if (!hold) holdError('Retention hold not found.', 'RETENTION_HOLD_NOT_FOUND', 404);
    if (hold.revoked_at !== null) holdError('Retention hold is already revoked.', 'RETENTION_HOLD_ALREADY_REVOKED', 409);
    const result = await tx.run(`UPDATE retention_legal_holds SET revoked_at = ?, revocation_reason = ?
      WHERE id = ? AND revoked_at IS NULL`, revokedAt, reason, id);
    if (Number(result.rowCount || 0) !== 1) {
      holdError('Retention hold is already revoked.', 'RETENTION_HOLD_ALREADY_REVOKED', 409);
    }
    return { id, revokedAt };
  });
}

// This positive predicate is the single definition of an active legal hold. Both
// eligible and held counts and both apply-time DELETE statements reuse it. The
// caller supplies the category and reference instant in that order.
const activeRetentionHold = alias => `EXISTS (
  SELECT 1 FROM retention_legal_holds h
   WHERE h.category = ? AND h.revoked_at IS NULL AND h.expires_at > ?
     AND (h.site_id IS NULL OR h.site_id = ${alias}.site_id)
)`;
// An open purchase order still needs its template-generation transition when a
// later item rollup is computed. Closed or deleted orders need no such evidence.
const requiredPurchaseOrderEvidence = `a.entity_type = 'purchase_order' AND a.action = 'update'
  AND a.changes LIKE '%"to":"template_generated"%' AND EXISTS (
    SELECT 1 FROM purchase_orders po WHERE po.id = a.entity_id AND po.closed_at IS NULL
  )`;
const auditEventsOlderThan = `FROM audit_events a WHERE a.at < ? AND NOT ${activeRetentionHold('a')}
  AND NOT (${requiredPurchaseOrderEvidence})`;
const heldAuditEvents = `FROM audit_events a WHERE a.at < ? AND ${activeRetentionHold('a')}
  AND NOT (${requiredPurchaseOrderEvidence})`;
// The configured age cutoff never makes the current UTC month eligible: its
// rows are summed by monthlyUsage() to enforce the assistant budget.
const assistantUsageOlderThan = `FROM assistant_usage u WHERE u.requested_at < ? AND u.requested_at < ?
  AND NOT ${activeRetentionHold('u')}`;
const heldAssistantUsage = `FROM assistant_usage u WHERE u.requested_at < ? AND u.requested_at < ?
  AND ${activeRetentionHold('u')}`;
const utcMonthStart = now => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString();

// A site must never be left without an enabled owner, and "the only owner" is the
// wrong test for that: two inactive owners would each see the other and both get
// disabled. The correct question is whether an owner would remain enabled *after*
// this run. An account is protected when it owns a site where every other owner
// would also be disabled here, or is already disabled.
// The rule is computed once and used both to plan and, inside the transaction, to
// apply, so the two cannot drift apart or race a membership change.
async function demoDisablePlan(executor, cutoff) {
  const demoAccounts = await executor.all(`SELECT u.id, ${demoActivity} AS last_activity
    FROM users u WHERE u.demo_sandbox = TRUE AND u.disabled_at IS NULL AND u.restricted_at IS NULL`);
  const stale = new Set(demoAccounts.filter(row => String(row.last_activity) < String(cutoff)).map(row => row.id));
  if (stale.size === 0) return { disable: [], protected: [] };
  const owners = await executor.all(`SELECT m.site_id, m.user_id FROM site_members m
    JOIN users o ON o.id = m.user_id WHERE m.role = 'owner' AND o.disabled_at IS NULL AND o.restricted_at IS NULL`);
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

// Core pruning routine. It must run inside a transaction: the window row and the
// DELETE have to share one unit of work, otherwise the trigger would refuse the
// delete or the window could leak into another statement.
async function pruneAuthEventsIn(tx, {
  cutoff, now = new Date(), userId = null, driver = 'sqlite',
}) {
  const cutoffDate = new Date(cutoff);
  const floor = new Date(now.getTime() - AUTH_EVENTS_MIN_AGE_DAYS * 86_400_000);
  if (!Number.isFinite(cutoffDate.getTime())) throw new RepositoryError(400, 'Invalid retention cutoff.', 'RETENTION_CUTOFF_INVALID');
  if (cutoffDate > floor) {
    throw new RepositoryError(400,
      `auth_events cannot be pruned newer than ${AUTH_EVENTS_MIN_AGE_DAYS} days.`,
      'RETENTION_CUTOFF_TOO_RECENT');
  }
  const cutoffIso = cutoffDate.toISOString();
  if (driver === 'pg') {
    const row = await tx.get('SELECT purge_auth_events_before(?, ?) AS deleted', cutoffIso, userId);
    return Number(row.deleted);
  }
  await tx.run(`INSERT INTO auth_events_retention_window (id, cutoff_at, opened_at)
    VALUES (1, ?, ?) ON CONFLICT (id) DO UPDATE
    SET cutoff_at = excluded.cutoff_at, opened_at = excluded.opened_at`,
  cutoffIso, now.toISOString());
  const scope = userId === null ? '' : ' AND user_id = ?';
  const params = userId === null ? [cutoffIso] : [cutoffIso, userId];
  const result = await tx.run(`DELETE FROM auth_events
    WHERE created_at < ?${scope} AND event <> 'account.erasure_objects_pending' AND NOT EXISTS (
      SELECT 1 FROM auth_event_investigations i
       WHERE i.auth_event_id = auth_events.id AND i.closed_at IS NULL
    )`, ...params);
  await tx.run('DELETE FROM auth_events_retention_window WHERE id = 1');
  return Number(result.rowCount || 0);
}

export async function pruneAuthEvents(db, { cutoff, now = new Date(), userId = null } = {}) {
  return db.transaction(tx => pruneAuthEventsIn(tx, { cutoff, now, userId, driver: db.kind || 'sqlite' }));
}

export async function planRetention(db, { now = new Date(), policy = DEFAULT_RETENTION } = {}) {
  const sessionCutoff = isoBefore(now, policy.expiredSessionsDays);
  const webauthnChallengeCutoff = now.toISOString();
  const authCutoff = isoBefore(now, policy.authEventsDays);
  const auditEventsCutoff = isoBefore(now, policy.auditEventsDays);
  const assistantUsageCutoff = isoBefore(now, policy.assistantUsageDays);
  const assistantUsageMonthStart = utcMonthStart(now);
  const signupCutoff = isoBefore(now, policy.signupRequestsDays);
  const invitationCutoff = isoBefore(now, policy.expiredInvitationsDays);
  const pendingSignupCutoff = isoBefore(now, policy.pendingSignupRequestsDays);
  const demoInactivityCutoff = isoBefore(now, policy.demoAccountInactiveDays);
  const demoDeletionCutoff = isoBefore(now, policy.demoAccountDeletionGraceDays);
  const demoPlan = await demoDisablePlan(db, demoInactivityCutoff);
  const counts = {
    expiredSessions: Number((await db.get(`SELECT COUNT(*) AS total FROM sessions ${expiredSessions}`,
      sessionCutoff, sessionCutoff)).total),
    expiredWebauthnChallenges: Number((await db.get(`SELECT COUNT(*) AS total FROM webauthn_challenges
      ${expiredWebauthnChallenges}`, webauthnChallengeCutoff)).total),
    authEvents: Number((await db.get(`SELECT COUNT(*) AS total ${authEventsOlderThan}`, authCutoff)).total),
    authEventsHeld: Number((await db.get(`SELECT COUNT(DISTINCT a.id) AS total ${heldAuthEvents}`, authCutoff)).total),
    auditEvents: Number((await db.get(`SELECT COUNT(*) AS total ${auditEventsOlderThan}`,
      auditEventsCutoff, 'audit_events', now.toISOString())).total),
    auditEventsHeld: Number((await db.get(`SELECT COUNT(*) AS total ${heldAuditEvents}`,
      auditEventsCutoff, 'audit_events', now.toISOString())).total),
    assistantUsage: Number((await db.get(`SELECT COUNT(*) AS total ${assistantUsageOlderThan}`,
      assistantUsageCutoff, assistantUsageMonthStart, 'assistant_usage', now.toISOString())).total),
    assistantUsageHeld: Number((await db.get(`SELECT COUNT(*) AS total ${heldAssistantUsage}`,
      assistantUsageCutoff, assistantUsageMonthStart, 'assistant_usage', now.toISOString())).total),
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
  const limits = {
    expiredSessions: policy.maxExpiredSessions,
    expiredWebauthnChallenges: policy.maxExpiredWebauthnChallenges,
    authEvents: policy.maxAuthEvents,
    auditEvents: policy.maxAuditEvents,
    assistantUsage: policy.maxAssistantUsage,
    closedSignupRequests: policy.maxSignupRequests,
    pendingSignupRequests: policy.maxSignupRequests,
    expiredInvitations: policy.maxExpiredInvitations,
    demoAccountsToDisable: policy.maxAccountDisables,
  };
  const exceeded = Object.fromEntries(Object.entries(limits)
    .filter(([step, limit]) => counts[step] > limit)
    .map(([step, limit]) => [step, { planned: counts[step], limit }]));
  return {
    policy,
    cutoffs: {
      sessions: sessionCutoff,
      webauthnChallenges: webauthnChallengeCutoff,
      authEvents: authCutoff,
      auditEvents: auditEventsCutoff,
      assistantUsage: assistantUsageCutoff,
      signupRequests: signupCutoff,
      invitations: invitationCutoff,
      pendingSignupRequests: pendingSignupCutoff,
      demoAccountInactivity: demoInactivityCutoff,
      demoAccountDeletion: demoDeletionCutoff,
    },
    counts,
    limits,
    exceeded,
    // Deletion of a disabled account is never automatic: it is a request with
    // its own referential-integrity gate. The job only counts candidates.
    blocked: {
      demoAccountDeletion: 'count only; definitive deletion requires an explicit account request',
    },
  };
}

const planStep = (name, planned, exceeded) => ({
  step: name,
  planned,
  deleted: 0,
  applied: false,
  skipped: exceeded ? 'threshold-exceeded' : 'dry-run',
});

export async function applyRetention(db, plan, { apply = false, now = new Date(), log = () => {} } = {}) {
  if (!apply) {
    const steps = Object.entries({
      expiredSessions: plan.counts.expiredSessions,
      expiredWebauthnChallenges: plan.counts.expiredWebauthnChallenges,
      authEvents: plan.counts.authEvents,
      auditEvents: plan.counts.auditEvents,
      assistantUsage: plan.counts.assistantUsage,
      closedSignupRequests: plan.counts.closedSignupRequests,
      pendingSignupRequests: plan.counts.pendingSignupRequests,
      expiredInvitations: plan.counts.expiredInvitations,
      demoAccountsToDisable: plan.counts.demoAccountsToDisable,
    }).map(([step, planned]) => planStep(step, planned, plan.exceeded?.[step]));
    for (const step of steps) log({ ...step, at: now.toISOString() });
    return { ...plan, applied: false, steps, deleted: null, deactivated: null };
  }

  const { cutoffs } = plan;
  const at = now.toISOString();
  const assistantUsageMonthStart = utcMonthStart(now);
  const steps = [];
  // The plan counts are point-in-time: eligible rows can appear between the plan
  // and the apply. Every step recounts its candidates inside the same transaction
  // as the destructive work, so the declared limit binds the rows present at
  // apply time rather than the plan-time snapshot. The skip log keeps the planned
  // count, the same shape and the same reason as a plan-time skip.
  const skip = (step, planned) => {
    const entry = { step, planned, deleted: 0, applied: false, skipped: 'threshold-exceeded' };
    steps.push(entry);
    log({ ...entry, at });
    return { skipped: true, deleted: 0, accounts: 0, sessionsRevoked: 0 };
  };
  const run = async (step, planned, limit, action) => {
    if (plan.exceeded?.[step]) return skip(step, planned);
    const result = await action(limit);
    if (result.skipped) return skip(step, planned);
    const logged = { step, planned, deleted: result.deleted, applied: true, skipped: null };
    steps.push(logged);
    log({ ...logged, at });
    return result;
  };

  // Each action recounts the eligible rows inside the transaction it runs the
  // destructive work in. Returning { skipped: true } aborts the step with the
  // threshold-exceeded reason, leaving the rows untouched.
  const sessions = await run('expiredSessions', plan.counts.expiredSessions, plan.limits?.expiredSessions,
    async limit => db.transaction(async tx => {
      const total = Number((await tx.get(`SELECT COUNT(*) AS total FROM sessions ${expiredSessions}`,
        cutoffs.sessions, cutoffs.sessions)).total);
      if (total > limit) return { skipped: true, deleted: 0 };
      return { skipped: false, deleted: Number((await tx.run(`DELETE FROM sessions ${expiredSessions}`,
        cutoffs.sessions, cutoffs.sessions)).rowCount || 0) };
    }));

  // Expired WebAuthn challenges have no user-facing authority mutation: they
  // are already invalid for authentication at the plan reference cutoff, and
  // the expiry-filtered delete shares one transaction with its eligibility
  // recount. The consume predicate independently prevents claiming expired rows.
  const webauthnChallenges = await run('expiredWebauthnChallenges',
    plan.counts.expiredWebauthnChallenges, plan.limits?.expiredWebauthnChallenges,
    async limit => db.transaction(async tx => {
      const total = Number((await tx.get(`SELECT COUNT(*) AS total FROM webauthn_challenges
        ${expiredWebauthnChallenges}`, cutoffs.webauthnChallenges)).total);
      if (total > limit) return { skipped: true, deleted: 0 };
      return { skipped: false, deleted: Number((await tx.run(`DELETE FROM webauthn_challenges
        ${expiredWebauthnChallenges}`, cutoffs.webauthnChallenges)).rowCount || 0) };
    }));

  // Disabling an account and revoking its sessions is one unit of work: the same
  // transaction either keeps the account usable or cuts it off entirely. The
  // candidate rule is recomputed here, so an owner who would leave a site without
  // an enabled administrator cannot be disabled even if membership changed after
  // the plan was computed, and the declared limit is re-enforced against the
  // recomputed candidates. This step must run before auth-event pruning: the
  // plan (and the re-computed rule) reads the last successful login from
  // auth_events, and deleting those events would turn every account into a
  // candidate anchored on its creation date.
  const deactivated = await run('demoAccountsToDisable', plan.counts.demoAccountsToDisable, plan.limits?.demoAccountsToDisable,
    // Disabling accounts and revoking their sessions is an account-lifecycle
    // mutation: it runs inside the global auth-mutation boundary, so it
    // serializes with deactivation/reactivation and the other authority
    // mutations instead of interleaving with them.
    async limit => withAuthMutation(db, async tx => {
      const demoPlan = await demoDisablePlan(tx, cutoffs.demoAccountInactivity);
      if (demoPlan.disable.length > limit) {
        return { skipped: true, deleted: 0, accounts: 0, sessionsRevoked: 0 };
      }
      const disabled = demoPlan.disable.length === 0 ? [] : (await tx.all(
        `UPDATE users SET disabled_at = ? WHERE id IN (${demoPlan.disable.map(() => '?').join(', ')})
          AND demo_sandbox = TRUE AND disabled_at IS NULL AND restricted_at IS NULL RETURNING id`,
        at, ...demoPlan.disable)).map(row => row.id);
      const revoked = disabled.length === 0 ? 0 : Number((await tx.run(`UPDATE sessions SET revoked_at = ?
        WHERE revoked_at IS NULL AND user_id IN (${disabled.map(() => '?').join(', ')})`,
      at, ...disabled)).rowCount || 0);
      return { skipped: false, accounts: disabled.length, sessionsRevoked: revoked, deleted: disabled.length };
    }));

  const authEvents = await run('authEvents', plan.counts.authEvents, plan.limits?.authEvents,
    async limit => db.transaction(async tx => {
      const total = Number((await tx.get(`SELECT COUNT(*) AS total ${authEventsOlderThan}`,
        cutoffs.authEvents)).total);
      if (total > limit) return { skipped: true, deleted: 0 };
      return { skipped: false, deleted: await pruneAuthEventsIn(tx, {
        cutoff: cutoffs.authEvents, now, driver: db.kind || 'sqlite',
      }) };
    }));

  const auditEvents = await run('auditEvents', plan.counts.auditEvents, plan.limits?.auditEvents,
    async limit => db.transaction(async tx => {
      const params = [cutoffs.auditEvents, 'audit_events', at];
      const total = Number((await tx.get(`SELECT COUNT(*) AS total ${auditEventsOlderThan}`, ...params)).total);
      if (total > limit) return { skipped: true, deleted: 0 };
      // On READ COMMITTED this statement takes a fresh snapshot after the
      // pre-count. Its guard therefore sees a hold revoked in between and
      // refuses an over-cap delete instead of relying on the earlier count.
      const deleted = Number((await tx.run(`DELETE FROM audit_events
        WHERE id IN (SELECT a.id ${auditEventsOlderThan})
          AND (SELECT COUNT(*) ${auditEventsOlderThan}) <= ?`,
      ...params, ...params, limit)).rowCount || 0);
      if (deleted === 0) {
        const current = Number((await tx.get(`SELECT COUNT(*) AS total ${auditEventsOlderThan}`, ...params)).total);
        if (current > limit) return { skipped: true, deleted: 0 };
      }
      return { skipped: false, deleted };
    }));

  const assistantUsage = await run('assistantUsage', plan.counts.assistantUsage, plan.limits?.assistantUsage,
    async limit => db.transaction(async tx => {
      const params = [cutoffs.assistantUsage, assistantUsageMonthStart, 'assistant_usage', at];
      const total = Number((await tx.get(`SELECT COUNT(*) AS total ${assistantUsageOlderThan}`, ...params)).total);
      if (total > limit) return { skipped: true, deleted: 0 };
      const deleted = Number((await tx.run(`DELETE FROM assistant_usage
        WHERE id IN (SELECT u.id ${assistantUsageOlderThan})
          AND (SELECT COUNT(*) ${assistantUsageOlderThan}) <= ?`,
      ...params, ...params, limit)).rowCount || 0);
      if (deleted === 0) {
        const current = Number((await tx.get(`SELECT COUNT(*) AS total ${assistantUsageOlderThan}`, ...params)).total);
        if (current > limit) return { skipped: true, deleted: 0 };
      }
      return { skipped: false, deleted };
    }));

  const invitations = await run('expiredInvitations', plan.counts.expiredInvitations, plan.limits?.expiredInvitations,
    async limit => db.transaction(async tx => {
      const total = Number((await tx.get(`SELECT COUNT(*) AS total FROM invitations ${expiredInvitations}`,
        cutoffs.invitations)).total);
      if (total > limit) return { skipped: true, deleted: 0 };
      return { skipped: false, deleted: Number((await tx.run(`DELETE FROM invitations ${expiredInvitations}`,
        cutoffs.invitations)).rowCount || 0) };
    }));

  const closed = await run('closedSignupRequests', plan.counts.closedSignupRequests, plan.limits?.closedSignupRequests,
    async limit => db.transaction(async tx => {
      const total = Number((await tx.get(`SELECT COUNT(*) AS total FROM signup_requests ${closedSignupRequests}`,
        cutoffs.signupRequests)).total);
      if (total > limit) return { skipped: true, deleted: 0 };
      return { skipped: false, deleted: Number((await tx.run(`DELETE FROM signup_requests ${closedSignupRequests}`,
        cutoffs.signupRequests)).rowCount || 0) };
    }));

  const pending = await run('pendingSignupRequests', plan.counts.pendingSignupRequests, plan.limits?.pendingSignupRequests,
    async limit => db.transaction(async tx => {
      const total = Number((await tx.get(`SELECT COUNT(*) AS total FROM signup_requests ${pendingSignupRequests}`,
        cutoffs.pendingSignupRequests)).total);
      if (total > limit) return { skipped: true, deleted: 0 };
      return { skipped: false, deleted: Number((await tx.run(`DELETE FROM signup_requests ${pendingSignupRequests}`,
        cutoffs.pendingSignupRequests)).rowCount || 0) };
    }));

  return {
    ...plan,
    applied: true,
    deleted: {
      expiredSessions: sessions.deleted,
      expiredWebauthnChallenges: webauthnChallenges.deleted,
      authEvents: authEvents.deleted,
      auditEvents: auditEvents.deleted,
      assistantUsage: assistantUsage.deleted,
      closedSignupRequests: closed.deleted,
      expiredInvitations: invitations.deleted,
      pendingSignupRequests: pending.deleted,
    },
    deactivated: {
      accounts: deactivated.accounts ?? 0,
      sessionsRevoked: deactivated.sessionsRevoked ?? 0,
    },
    steps,
    skipped: steps.filter(step => step.skipped).map(step => step.step),
  };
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
    limits: result.limits || null,
    exceeded: result.exceeded || null,
    steps: result.steps || null,
    deleted: result.deleted || null,
    deactivated: result.deactivated || null,
    blocked: result.blocked || null,
  }));
}

// ---------------------------------------------------------------------------
// Definitive deletion of a deactivated account
// ---------------------------------------------------------------------------

const SAFE_ACCOUNT_REFERENCES = new Set([
  'sessions.user_id',
  'webauthn_credentials.user_id',
  'webauthn_challenges.user_id',
  'password_resets.user_id',
  'user_permissions.user_id',
  'dashboard_layouts.owner_id',
  'view_settings.owner_id',
  'site_members.user_id',
  'member_module_access.user_id',
]);

const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/;

// auth_events is discovered as a foreign key of users by pragma/pg_constraint
// after migration 111, but it is handled by the explicit recent/held/eligible
// checks below and by the retention pruner, never by the generic blocking loop:
// qualifying events are pruned inside the deletion transaction, and only the
// recent or held ones block. Treating every event as a blocking reference
// would make deletion impossible for any account with history.
const FK_LOOKUP_SKIP = new Set(['auth_events.user_id']);

export class AccountDeletionBlockedError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'AccountDeletionBlockedError';
    this.code = code;
    this.status = 409;
    this.details = details;
  }
}

async function userForeignKeys(db, driver = db.kind || 'sqlite') {
  if (driver === 'pg') {
    const rows = await db.all(`SELECT c.conrelid::regclass::text AS child, a.attname AS column
      FROM pg_constraint c
      JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = ANY(c.conkey)
      WHERE c.contype = 'f' AND c.confrelid = 'users'::regclass`);
    return rows.map(row => ({
      table: String(row.child).split('.').pop().replace(/^"|"$/g, ''),
      column: row.column,
    }));
  }
  const tables = await db.all(`SELECT name FROM main.sqlite_schema
    WHERE type = 'table' AND name NOT GLOB 'sqlite_*'`);
  const references = [];
  for (const { name } of tables) {
    const rows = await db.all('SELECT * FROM pragma_foreign_key_list(?)', name);
    for (const row of rows) {
      if (row.table === 'users' && row.from) references.push({ table: name, column: row.from });
    }
  }
  return references;
}

export async function accountDeletionBlockers(db, userId, { now = new Date(), policy = retentionPolicy(), driver = db.kind || 'sqlite' } = {}) {
  const account = await db.get('SELECT id, email, disabled_at FROM users WHERE id = ?', userId);
  if (!account) throw new AccountDeletionBlockedError('ACCOUNT_NOT_FOUND', 'Account not found.', { userId });
  if (!account.disabled_at) {
    throw new AccountDeletionBlockedError('ACCOUNT_NOT_DISABLED',
      'Only a deactivated account can be deleted definitively.', { userId });
  }
  const references = await userForeignKeys(db, driver);
  const blocking = [];
  const safe = [];
  for (const reference of references) {
    if (!IDENTIFIER.test(reference.table) || !IDENTIFIER.test(reference.column)) {
      throw new AccountDeletionBlockedError('ACCOUNT_REFERENCE_UNSAFE',
        'A foreign key to users has an unsupported identifier.', { reference });
    }
    if (FK_LOOKUP_SKIP.has(`${reference.table}.${reference.column}`)) continue;
    if (reference.table === 'view_settings' && reference.column === 'owner_id') {
      // A shared view is exposed to every site member: it is not account-owned
      // state and must block deletion. Only private views may be removed.
      const shared = Number((await db.get(`SELECT COUNT(*) AS total FROM "${reference.table}"
        WHERE "${reference.column}" = ? AND shared = TRUE`, userId)).total);
      if (shared > 0) blocking.push({ ...reference, count: shared });
      const privateCount = Number((await db.get(`SELECT COUNT(*) AS total FROM "${reference.table}"
        WHERE "${reference.column}" = ? AND shared = FALSE`, userId)).total);
      if (privateCount > 0) safe.push({ ...reference, count: privateCount });
      continue;
    }
    const total = Number((await db.get(`SELECT COUNT(*) AS total FROM "${reference.table}"
      WHERE "${reference.column}" = ?`, userId)).total);
    if (total === 0) continue;
    const entry = { ...reference, count: total };
    (SAFE_ACCOUNT_REFERENCES.has(`${reference.table}.${reference.column}`) ? safe : blocking).push(entry);
  }
  // audit_events.actor is a plain TEXT reference to users: it is invisible to
  // the foreign-key discovery above, so it is checked explicitly. Deleting the
  // account would leave events whose actor name later resolves to null.
  const auditTotal = Number((await db.get('SELECT COUNT(*) AS total FROM audit_events WHERE actor = ?', userId)).total);
  if (auditTotal > 0) blocking.push({ table: 'audit_events', column: 'actor', count: auditTotal });
  const cutoff = isoBefore(now, policy.authEventsDays);
  const authTotal = Number((await db.get('SELECT COUNT(*) AS total FROM auth_events WHERE user_id = ?', userId)).total);
  const held = Number((await db.get(`SELECT COUNT(*) AS total FROM auth_events a
    JOIN auth_event_investigations i ON i.auth_event_id = a.id
    WHERE a.user_id = ? AND i.closed_at IS NULL`, userId)).total);
  const recent = Number((await db.get(`SELECT COUNT(*) AS total FROM auth_events
    WHERE user_id = ? AND created_at >= ?`, userId, cutoff)).total);
  const eligible = Number((await db.get(`SELECT COUNT(*) AS total FROM auth_events
    WHERE user_id = ? AND created_at < ? AND event <> 'account.erasure_objects_pending' AND ${openHold}`, userId, cutoff)).total);
  return {
    account: { id: account.id, email: account.email, disabledAt: account.disabled_at },
    cutoff,
    blocking,
    safe,
    authEvents: { total: authTotal, recent, held, eligible },
  };
}

function assertDeletable(blockers, message) {
  if (blockers.blocking.length > 0 || blockers.authEvents.recent > 0 || blockers.authEvents.held > 0) {
    throw new AccountDeletionBlockedError('ACCOUNT_DELETION_BLOCKED', message, blockers);
  }
}

export async function deleteDeactivatedAccount(db, userId, { now = new Date(), apply = false, policy = retentionPolicy() } = {}) {
  // The driver travels explicitly: a transactional executor (pg) drops the
  // storage's kind, and the FK discovery has to follow the real dialect.
  const driver = db.kind || 'sqlite';
  // Outer preflight: gives the dry-run the reference picture up front. It is
  // only a plan -- the checks below are recomputed inside the transaction.
  const blockers = await accountDeletionBlockers(db, userId, { now, policy, driver });
  assertDeletable(blockers, 'The account is still referenced; nothing was deleted.');
  if (!apply) return { applied: false, removed: null, ...blockers };

  // Deleting an account is an account-lifecycle mutation: the apply
  // transaction runs inside the global auth-mutation boundary, so the
  // destructive pass cannot interleave with a concurrent reactivation or
  // with any other authority mutation. The preflight above stays outside the
  // boundary: it is read-only.
  const { deleted, revalidated } = await withAuthMutation(db, async tx => {
    // Revalidate inside the transaction: an event inserted between the
    // preflight and here (e.g. a concurrent failed login on the disabled
    // account) must abort the deletion, not be left dangling.
    const revalidated = await accountDeletionBlockers(tx, userId, { now, policy, driver });
    assertDeletable(revalidated,
      'The account became referenced while the deletion was applied; nothing was deleted.');
    const authEvents = await pruneAuthEventsIn(tx, {
      cutoff: revalidated.cutoff, now, userId, driver,
    });
    const deleted = { authEvents };
    for (const reference of revalidated.safe) {
      const predicate = reference.table === 'view_settings' ? ' AND shared = FALSE' : '';
      const result = await tx.run(`DELETE FROM "${reference.table}" WHERE "${reference.column}" = ?${predicate}`, userId);
      deleted[`${reference.table}.${reference.column}`] = Number(result.rowCount || 0);
    }
    const account = await tx.run('DELETE FROM users WHERE id = ?', userId);
    if (Number(account.rowCount || 0) !== 1) {
      throw new AccountDeletionBlockedError('ACCOUNT_DELETION_FAILED',
        'The account disappeared during deletion; the transaction was rolled back.', { userId });
    }
    deleted.account = 1;
    return { deleted, revalidated };
  });
  return { applied: true, removed: deleted, ...revalidated };
}
