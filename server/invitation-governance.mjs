// Invitation governance ledger: the application layer over the schema added
// by migration 125 (`invitation_requests` head + `invitation_request_events`
// append-only history).
//
// State machine (slice-1 statuses):
//   requested -> verified -> approved -> issued -> activated
//   activated -> suspended -> reinstated (back to activated)
//   any live status -> denied | revoked
//   approved (with an expired approval) -> expired
//   activated | suspended with a past access_expires_at -> access_expired
// The terminal states are denied, expired, revoked and access_expired.
//
// Every successful transition is one UPDATE of the head plus exactly one
// `invitation_request_events` row: version = previous head version + 1,
// actor_kind/actor_ref from the caller. A rejected attempt (wrong status,
// missing approval references, expired approval, ...) writes nothing: the
// transaction rolls back. The identity columns of the head are immutable
// (SQL trigger); this module never updates them. The subject email is stored
// only as an HMAC-SHA-256 hex value with a key id; the clear email is never
// stored or logged. Ledger rows are not touched by the invitation retention
// purge of `invitations`.
// The ledger's own retention purge (purgeLedgerOlderThan) removes the
// history older than RETENTION_LEDGER_DAYS together with the heads that
// have no event left in the retention window.

import { createHmac, randomUUID } from 'node:crypto';
import { RepositoryError } from './repository.mjs';
import { withAuthMutation } from './auth-mutation-lock.mjs';

export const HMAC_KEY_PREFIX = 'INVITATION_LEDGER_HMAC_KEY_';
const ACTOR_KINDS = ['user', 'operator_cli', 'system'];
const REQUESTER_KINDS = ['owner_initiated', 'external_request'];
const SITE_ROLES = ['owner', 'editor', 'verifier', 'viewer'];
const LIVE_STATUSES = ['requested', 'verified', 'approved', 'issued', 'activated', 'suspended'];
const ACCESS_STATUSES = ['activated', 'suspended'];
const TERMINAL_STATUSES = ['denied', 'expired', 'revoked', 'access_expired'];
const DEFAULT_APPROVAL_TTL_HOURS = 7 * 24;
const HEX_KEY_PATTERN = /^(?:[0-9a-fA-F]{32}|[0-9a-fA-F]{64})$/;
const KEY_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;
const ISO_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/;

const OPERATOR_ACTOR = { kind: 'operator_cli', ref: null };

const fail = (status, message, code) => { throw new RepositoryError(status, message, code); };
const invalid = (message, code = 'VALIDATION_ERROR') => fail(400, message, code);
const notFound = () => fail(404, 'Invitation request not found.', 'INVITATION_REQUEST_NOT_FOUND');
const conflict = (message, code) => fail(409, message, code);
const transitionError = (from, to) => fail(409, `Transition from ${from} to ${to} is not allowed.`, 'INVITATION_TRANSITION');
const notApproved = message => fail(409, message, 'INVITATION_NOT_APPROVED');
const notExpiredAccess = message => fail(409, message, 'INVITATION_ACCESS_NOT_EXPIRED');
const approvalNotExpired = message => fail(409, message, 'INVITATION_APPROVAL_NOT_EXPIRED');
const approvalRefInUse = () => fail(409, 'This approval_ref is already used by another invitation request.', 'APPROVAL_REF_IN_USE');

// Storage wrappers in tests may not carry isUniqueViolation; classify the
// two driver shapes directly when the storage does not provide it.
function isUniqueViolation(db, error) {
  if (typeof db?.isUniqueViolation === 'function') return db.isUniqueViolation(error);
  return error?.code === '23505' || error?.errcode === 2067 || error?.errcode === 1555;
}

// ---- input validation helpers

function requireText(value, field, { max = 500, min = 1 } = {}) {
  if (typeof value !== 'string') invalid(`${field} is required.`);
  const text = value.trim();
  if (text.length < min || text.length === 0) invalid(`${field} is required.`);
  if (text.length > max) invalid(`${field} is too long.`);
  return text;
}

function optionalText(value, field, max = 1000) {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') invalid(`${field} must be a string.`);
  const text = value.trim();
  if (!text) return null;
  if (text.length > max) invalid(`${field} is too long.`);
  return text;
}

function objectInput(input, message = 'Expected an object.') {
  if (!input || typeof input !== 'object' || Array.isArray(input)) invalid(message);
  return input;
}

// ---- email pseudonymisation

export function normalizeEmail(email) {
  if (typeof email !== 'string' || !email.trim()) invalid('Email is required.');
  return email.normalize('NFKC').trim().toLowerCase();
}

export function hmacKeyIds(env = process.env) {
  return Object.keys(env ?? {}).filter(name => name.startsWith(HMAC_KEY_PREFIX))
    .map(name => name.slice(HMAC_KEY_PREFIX.length)).sort();
}

function hmacKeyMaterial(keyId, env = process.env) {
  if (typeof keyId !== 'string' || !KEY_ID_PATTERN.test(keyId)) {
    invalid('Invalid HMAC key id.', 'INVITATION_HMAC_KEY_ID_INVALID');
  }
  const name = `${HMAC_KEY_PREFIX}${keyId}`;
  const raw = env?.[name];
  if (typeof raw !== 'string' || !HEX_KEY_PATTERN.test(raw.trim())) {
    fail(500, `HMAC key ${keyId} is not configured with 32 or 64 hex characters.`, 'INVITATION_HMAC_KEY_INVALID');
  }
  return Buffer.from(raw.trim(), 'hex');
}

// The subject email is stored only as this HMAC-SHA-256 hex digest.
export function subjectEmailHmac(email, keyId, env = process.env) {
  const normalized = normalizeEmail(email);
  const key = hmacKeyMaterial(keyId, env);
  return createHmac('sha256', key).update(normalized).digest('hex');
}

function defaultHmacKeyId() {
  const ids = hmacKeyIds();
  if (!ids.length) fail(500, 'No HMAC key configured: set INVITATION_LEDGER_HMAC_KEY_<KEYID>.', 'INVITATION_HMAC_KEY_MISSING');
  return ids[0];
}

// ---- approval validity window

export function invitationApprovalTtlHours(env = process.env) {
  const raw = env?.INVITATION_APPROVAL_TTL_HOURS;
  if (raw === undefined || raw === null || String(raw).trim() === '') return DEFAULT_APPROVAL_TTL_HOURS;
  const value = Number(raw);
  if (!Number.isInteger(value) || value <= 0) {
    fail(500, 'INVITATION_APPROVAL_TTL_HOURS must be a positive integer number of hours.', 'INVITATION_APPROVAL_TTL_INVALID');
  }
  return value;
}

// ---- actors

function actorOf(actor) {
  if (actor === undefined || actor === null) return OPERATOR_ACTOR;
  if (typeof actor === 'string') return { kind: 'user', ref: actor };
  if (typeof actor !== 'object' || !ACTOR_KINDS.includes(actor.kind)) invalid('Invalid actor kind.');
  return { kind: actor.kind, ref: optionalText(actor.ref, 'actor_ref', 200) };
}

// ---- transaction helpers

async function findRequest(tx, id) {
  if (typeof id !== 'string' || !id.trim()) invalid('id is required.');
  return tx.get('SELECT * FROM invitation_requests WHERE id = ?', id.trim());
}

async function appendEvent(tx, requestId, event, actor, at, note) {
  const head = await tx.get('SELECT version FROM invitation_requests WHERE id = ?', requestId);
  if (!head) throw notFound();
  await tx.run(`INSERT INTO invitation_request_events
    (id, request_id, event, actor_kind, actor_ref, at, note, version)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    randomUUID(), requestId, event, actor.kind, actor.ref, at, note ?? null, head.version);
}

// Move a request along its state machine. `from` is the only status the move
// is allowed from (an array lists several); the UPDATE is guarded by
// `id = ? AND status = ?`, so a concurrent transition aborts it.
async function transition(tx, id, { from, to, event, set = [], actor, note }) {
  const existing = await findRequest(tx, id);
  if (!existing) throw notFound();
  const allowed = Array.isArray(from) ? from : [from];
  if (!allowed.includes(existing.status)) throw transitionError(existing.status, to);
  const at = new Date().toISOString();
  const assignments = ['status = ?', 'updated_at = ?', 'version = version + 1', ...set.map(([column]) => `${column} = ?`)];
  const params = [to, at, ...set.flatMap(([, value]) => [value]), id, existing.status];
  const result = await tx.run(`UPDATE invitation_requests SET ${assignments.join(', ')}
    WHERE id = ? AND status = ?`, ...params);
  if (Number(result?.rowCount ?? 1) === 0) throw transitionError(existing.status, to);
  await appendEvent(tx, id, event ?? to, actor, at, note ?? null);
  return findRequest(tx, id);
}

function isoTimestamp(value, field) {
  if (typeof value !== 'string' || !ISO_PATTERN.test(value)) invalid(`${field} must be an ISO-8601 UTC timestamp.`);
  // The pattern alone accepts impossible calendar values (2026-99-99): the
  // sweep compares strings lexically, so a fake date would corrupt expiry.
  // Round-trip through Date and compare on the same fractional-second
  // precision as the input, so valid inputs like `.1Z` or no fraction pass.
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) invalid(`${field} must be a real UTC timestamp.`);
  const fraction = value.match(/\.(\d+)Z$/);
  const truncated = fraction
    ? Math.floor(parsed.getTime() / 1000) * 1000 + Number(fraction[1].padEnd(3, '0').slice(0, 3))
    : Math.floor(parsed.getTime() / 1000) * 1000;
  if (parsed.getTime() !== truncated) invalid(`${field} must be a real UTC timestamp.`);
  return value;
}

// ---- create

export async function createInvitationRequest(db, input = {}, actor = OPERATOR_ACTOR) {
  return db.transaction(async tx => {
    objectInput(input);
    const email = requireText(input.email, 'email', { max: 254 });
    const normalizedEmail = normalizeEmail(email);
    const keyId = input.hmacKeyId === undefined || input.hmacKeyId === null ? defaultHmacKeyId() : input.hmacKeyId;
    const hmac = subjectEmailHmac(normalizedEmail, keyId);
    const requesterRef = requireText(input.requester_ref, 'requester_ref', { max: 200 });
    const organisation = requireText(input.subject_organisation, 'subject_organisation', { max: 200 });
    const purpose = requireText(input.purpose, 'purpose', { max: 500 });
    const requesterKind = input.requester_kind === undefined || input.requester_kind === null ? 'owner_initiated' : requireText(input.requester_kind, 'requester_kind', { max: 64 });
    if (!REQUESTER_KINDS.includes(requesterKind)) invalid(`requester_kind must be one of ${REQUESTER_KINDS.join(', ')}.`);
    let siteId = null;
    let siteRole = null;
    if (input.site_id !== undefined && input.site_id !== null) {
      if (!input.site_role) invalid('Supply a site id and a site role together.');
      siteId = requireText(input.site_id, 'site_id', { max: 64 });
      siteRole = requireText(input.site_role, 'site_role');
      if (!SITE_ROLES.includes(siteRole)) invalid(`site_role must be one of ${SITE_ROLES.join(', ')}.`);
      const site = await tx.get('SELECT id FROM sites WHERE id = ?', siteId);
      if (!site) fail(404, 'Site not found.', 'SITE_NOT_FOUND');
    } else if (input.site_role !== undefined && input.site_role !== null) {
      invalid('Supply a site id and a site role together.');
    }
    // The live-subject check must cover every configured key: during key
    // rotation the same normalized email maps to a different digest per key,
    // and the unique index alone cannot catch a cross-key duplicate.
    const keyIds = hmacKeyIds();
    const digests = keyIds.map(keyId => subjectEmailHmac(normalizedEmail, keyId));
    const live = await tx.get(`SELECT id FROM invitation_requests
      WHERE subject_email_hmac IN (${digests.map(() => '?').join(',')}) AND status IN (${LIVE_STATUSES.map(() => '?').join(',')})`,
      ...digests, ...LIVE_STATUSES);
    if (live) conflict('A live request already exists for this subject email.', 'INVITATION_REQUEST_EXISTS');
    const at = new Date().toISOString();
    const id = randomUUID();
    await tx.run(`INSERT INTO invitation_requests
      (id, status, version, requested_at, updated_at, requester_kind, requester_ref,
       subject_email_hmac, hmac_key_id, subject_organisation, purpose, site_id, site_role)
      VALUES (?, 'requested', 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id, at, at, requesterKind, requesterRef, hmac, keyId, organisation, purpose, siteId, siteRole);
    await appendEvent(tx, id, 'requested', actorOf(actor), at, null);
    return findRequest(tx, id);
  });
}

// ---- verify

export async function verifyInvitationRequest(db, id, input = {}, actor = OPERATOR_ACTOR) {
  return db.transaction(async tx => transition(tx, id, { from: ['requested'], to: 'verified', actor: actorOf(actor) }));
}

// ---- approve

export async function approveInvitationRequest(db, id, input = {}, actor = OPERATOR_ACTOR) {
  objectInput(input);
  const approverRef = requireText(input.approver_ref, 'approver_ref', { max: 200 });
  // requireText trims: uniqueness applies to the stored trimmed value,
  // with no case-folding.
  const approvalRef = requireText(input.approval_ref, 'approval_ref', { max: 500 });
  try {
    return await db.transaction(async tx => {
      const at = new Date().toISOString();
      const validUntil = new Date(Date.parse(at) + invitationApprovalTtlHours() * 60 * 60 * 1000).toISOString();
      // Pre-check for a different request already owning this ref. A
      // request that is not verified keeps the transition error (so
      // re-approving the same request stays INVITATION_TRANSITION, never
      // APPROVAL_REF_IN_USE against itself).
      const existing = await findRequest(tx, id);
      if (!existing) throw notFound();
      if (existing.status === 'verified') {
        const clash = await tx.get(
          'SELECT id FROM invitation_requests WHERE approval_ref = ? AND id <> ?',
          approvalRef, existing.id);
        if (clash) throw approvalRefInUse();
      }
      return transition(tx, id, {
        from: ['verified'], to: 'approved',
        set: [['approved_at', at], ['approver_ref', approverRef], ['approval_ref', approvalRef], ['approval_valid_until', validUntil]],
        actor: actorOf(actor),
        note: optionalText(input.note, 'note', 1000),
      });
    });
  } catch (error) {
    // Race lost after the pre-check: the partial unique index (migration
    // 128) refused the UPDATE. Same conflict, and the transaction has
    // already rolled back, so no state changed.
    if (isUniqueViolation(db, error)) throw approvalRefInUse();
    throw error;
  }
}

// ---- issue

export async function issueInvitationRequest(db, id, input = {}, actor = OPERATOR_ACTOR) {
  objectInput(input);
  let invitationId = null;
  if (input.invitation_id !== undefined && input.invitation_id !== null) {
    invitationId = requireText(input.invitation_id, 'invitation_id', { max: 500 });
  }
  const note = optionalText(input.note, 'note', 1000);
  return db.transaction(async tx => {
    const request = await findRequest(tx, id);
    if (!request) throw notFound();
    if (request.status !== 'approved') throw transitionError(request.status, 'issued');
    if (!request.approval_valid_until || Date.parse(request.approval_valid_until) <= Date.now()) {
      throw notApproved('The request has no unexpired approval to issue from.');
    }
    return transition(tx, id, {
      from: ['approved'],
      to: 'issued',
      set: invitationId ? [['invitation_id', invitationId]] : [],
      actor: actorOf(actor),
      // The event trail has no invitation_id column (no migration 126): the
      // emission link is carried by the event's note when the issue links
      // an invitation; the head keeps the invitation_id column.
      note: invitationId ?? note ?? null,
    });
  });
}

// ---- issue eligibility gate
//
// The HTTP emission route (POST /api/admin/invitations with a request_id)
// proves, before any invitation row is created, that the ledger request is
// approved for the same subject email, inside its approval validity window
// and within the site/role scope of the invitation being created: the
// invitation is issued only from a request the emission proves eligible.

export async function assertApprovedForIssue(db, requestId, email, options = {}) {
  if (typeof requestId !== 'string' || !requestId.trim()) throw notFound();
  // getInvitationRequest semantics: a missing request is not found.
  const request = await getInvitationRequest(db, requestId);
  const { siteId = null, siteRole = null } = options ?? {};
  // options.now (Date or ISO string) is the single reference time, exactly
  // like the ledger retention purge; default Date.now().
  const now = referenceTime(options);
  if (request.status !== 'approved'
    || !request.approval_valid_until
    || Date.parse(request.approval_valid_until) <= now) {
    throw notApproved('The request is not approved for issuance.');
  }
  if (subjectEmailHmac(email, request.hmac_key_id) !== request.subject_email_hmac) {
    throw notApproved('The request belongs to a different subject email.');
  }
  // The site id is normalized (the HTTP route derives it from a lowercased
  // cantiere_id); null matches only null.
  const expectedSiteId = siteId === null || siteId === undefined ? null : String(siteId).toLowerCase();
  if (request.site_id !== expectedSiteId || request.site_role !== siteRole) {
    throw notApproved('The request does not match the site and role of the invitation being created.');
  }
  return request;
}

// ---- record activation

export async function recordActivationInvitationRequest(db, id, input = {}, actor = OPERATOR_ACTOR) {
  objectInput(input);
  let accessExpiresAt = null;
  if (input.access_expires_at !== undefined && input.access_expires_at !== null) {
    accessExpiresAt = isoTimestamp(input.access_expires_at, 'access_expires_at');
    // Store a fixed millisecond representation: the expiry sweep compares
    // strings lexically, so 'Z' would sort after '.' and break chronology.
    accessExpiresAt = new Date(accessExpiresAt).toISOString();
  }
  return withAuthMutation(db, async tx => {
    const request = await transition(tx, id, {
      from: ['issued'], to: 'activated',
      set: accessExpiresAt ? [['access_expires_at', accessExpiresAt]] : [],
      actor: actorOf(actor),
    });
    // The recipient may have activated before the operator recorded the
    // expiry: the account already exists and login/session checks read its
    // own column, so the recorded expiry is propagated to that account too.
    // The shared authority boundary serializes this with activation on
    // PostgreSQL, so a concurrent pair cannot leave the account without it.
    if (accessExpiresAt && request.invitation_id) {
      const invitation = await tx.get('SELECT email FROM invitations WHERE id = ?', request.invitation_id);
      if (invitation?.email) {
        // Match the account the way signup normalizes it (trim + lowercase),
        // not the ledger's NFKC form: the two differ for compatibility glyphs.
        const accountEmail = String(invitation.email).trim().toLowerCase();
        await tx.run('UPDATE users SET access_expires_at = ? WHERE lower(email) = ?',
          accessExpiresAt, accountEmail);
      }
    }
    return request;
  });
}

// ---- suspend / reinstate

export async function suspendInvitationRequest(db, id, input = {}, actor = OPERATOR_ACTOR) {
  objectInput(input);
  return db.transaction(async tx => transition(tx, id, {
    from: ['activated'], to: 'suspended',
    actor: actorOf(actor),
    note: optionalText(input.note, 'note', 1000),
  }));
}

export async function reinstateInvitationRequest(db, id, input = {}, actor = OPERATOR_ACTOR) {
  objectInput(input);
  return db.transaction(async tx => transition(tx, id, {
    from: ['suspended'], to: 'activated', event: 'reinstated',
    actor: actorOf(actor),
  }));
}

// ---- deny / revoke

export async function denyInvitationRequest(db, id, input = {}, actor = OPERATOR_ACTOR) {
  objectInput(input);
  return db.transaction(async tx => transition(tx, id, {
    from: LIVE_STATUSES, to: 'denied',
    actor: actorOf(actor),
    note: optionalText(input.reason, 'reason', 1000) ?? optionalText(input.note, 'note', 1000),
  }));
}

export async function revokeInvitationRequest(db, id, input = {}, actor = OPERATOR_ACTOR) {
  objectInput(input);
  const reason = requireText(input.reason, 'reason', { max: 500 });
  return db.transaction(async tx => transition(tx, id, {
    from: LIVE_STATUSES, to: 'revoked',
    set: [['revoked_at', new Date().toISOString()], ['revoke_reason', reason]],
    actor: actorOf(actor),
  }));
}

// ---- approval expiry and access expiry

export async function expireApprovalInvitationRequest(db, id, input = {}, actor = OPERATOR_ACTOR) {
  return db.transaction(async tx => {
    const request = await findRequest(tx, id);
    if (!request) throw notFound();
    if (request.status !== 'approved') throw transitionError(request.status, 'expired');
    if (!request.approval_valid_until || Date.parse(request.approval_valid_until) > Date.now()) {
      throw approvalNotExpired('The approval is still valid.');
    }
    return transition(tx, id, { from: ['approved'], to: 'expired', actor: actorOf(actor) });
  });
}

async function expireAccessTx(tx, id, actor = OPERATOR_ACTOR, now = Date.now()) {
  const request = await findRequest(tx, id);
  if (!request) throw notFound();
  if (!ACCESS_STATUSES.includes(request.status)) throw transitionError(request.status, 'access_expired');
  if (!request.access_expires_at || Date.parse(request.access_expires_at) > now) {
    throw notExpiredAccess('The access has not expired.');
  }
  return transition(tx, id, { from: ACCESS_STATUSES, to: 'access_expired', actor: actorOf(actor) });
}

export async function expireAccessInvitationRequest(db, id, input = {}, actor = OPERATOR_ACTOR) {
  return db.transaction(async tx => expireAccessTx(tx, id, actor));
}

// Operator sweep: mark every access past access_expires_at as access_expired.
// Idempotent: rows already access_expired are not selected again. The caller's
// `options.now` is the single reference time for both selection and the
// per-row re-check, and every event carries the sweep's actor.
export async function expireDueInvitationRequests(db, options = {}) {
  const reference = options.now instanceof Date ? options.now.getTime() : Date.parse(options.now ?? new Date());
  if (Number.isNaN(reference)) invalid('options.now must be a valid timestamp.');
  const sweepActor = options.actor ? actorOf(options.actor) : OPERATOR_ACTOR;
  return db.transaction(async tx => {
    const due = await tx.all(`SELECT id FROM invitation_requests
      WHERE status IN ('activated', 'suspended') AND access_expires_at IS NOT NULL
        AND access_expires_at <= ?`, new Date(reference).toISOString());
    const expired = [];
    for (const row of due) {
      await expireAccessTx(tx, row.id, sweepActor, reference);
      expired.push(row.id);
    }
    return { expired, count: expired.length };
  });
}

// ---- ledger retention purge
//
// The ledger history is kept for RETENTION_LEDGER_DAYS (default 365, env
// override RETENTION_LEDGER_DAYS). An event is removable only when its head
// is gone: the event trail is append-only, so the purge removes the heads
// whose events are all older than the cutoff; their history (every event of
// those heads is older than the cutoff) is removed with the head. Events
// with `at` >= cutoff are never removed, so a head that still has an event
// in the retention window stays with its whole history.

export const DEFAULT_LEDGER_RETENTION_DAYS = 365;

export function ledgerRetentionDays(env = process.env) {
  const raw = env?.RETENTION_LEDGER_DAYS;
  if (raw === undefined || raw === null || String(raw).trim() === '') return DEFAULT_LEDGER_RETENTION_DAYS;
  const value = Number(raw);
  if (!Number.isInteger(value) || value <= 0) {
    fail(500, 'RETENTION_LEDGER_DAYS must be a positive integer number of days.', 'RETENTION_LEDGER_DAYS_INVALID');
  }
  return value;
}

// The single reference time for `options.now` (Date or ISO string), the
// same rule as the ledger retention purge: default Date.now().
function referenceTime(options) {
  if (options?.now === undefined || options?.now === null) return Date.now();
  if (options.now instanceof Date) return options.now.getTime();
  if (typeof options.now === 'string') {
    const parsed = Date.parse(options.now);
    if (Number.isNaN(parsed)) invalid('options.now must be a valid timestamp.');
    return parsed;
  }
  invalid('options.now must be a valid timestamp.');
}

export async function purgeLedgerOlderThan(db, options = {}) {
  const reference = referenceTime(options);
  let days = DEFAULT_LEDGER_RETENTION_DAYS;
  if (options?.days !== undefined && options?.days !== null) {
    if (!Number.isInteger(options.days) || options.days <= 0) fail(400, 'days must be a positive integer.', 'RETENTION_DAYS_INVALID');
    days = options.days;
  } else {
    days = ledgerRetentionDays();
  }
  const cutoff = new Date(reference - days * 24 * 60 * 60 * 1000).toISOString();
  // PostgreSQL only: row locks must be taken explicitly; SQLite serializes
  // writers, so locking is a no-op there.
  const rowLock = db.kind === 'pg' ? ' FOR UPDATE' : '';
  return db.transaction(async tx => {
    const batchLimit = 500;
    let deletedEvents = 0;
    let deletedHeads = 0;
    for (;;) {
      // A head is purged when none of its events is inside the retention
      // window; then every event of the head is older than the cutoff.
      const batch = await tx.all(`SELECT h.id FROM invitation_requests h
        WHERE NOT EXISTS (SELECT 1 FROM invitation_request_events e
          WHERE e.request_id = h.id AND e.at >= ?)
        ORDER BY h.id LIMIT ?`, cutoff, batchLimit);
      if (batch.length === 0) break;
      const ids = batch.map(row => row.id);
      const placeholders = ids.map(() => '?').join(',');
      // Lock the candidate heads before re-checking eligibility: every
      // transition writes the head row inside its transaction, so a
      // concurrent transition either already committed (visible to the
      // re-check below) or blocks until this purge commits.
      await tx.run(`SELECT id FROM invitation_requests WHERE id IN (${placeholders})${rowLock}`, ...ids);
      const eligible = await tx.all(`SELECT h.id FROM invitation_requests h
        WHERE h.id IN (${placeholders})
          AND NOT EXISTS (SELECT 1 FROM invitation_request_events e
            WHERE e.request_id = h.id AND e.at >= ?)`, ...ids, cutoff);
      if (eligible.length === 0) break;
      const eligibleIds = eligible.map(row => row.id);
      const eligiblePlaceholders = eligibleIds.map(() => '?').join(',');
      const counted = await tx.get(`SELECT count(*) AS total FROM invitation_request_events WHERE request_id IN (${eligiblePlaceholders})`, ...eligibleIds);
      deletedEvents += Number(counted?.total ?? 0);
      await tx.run(`DELETE FROM invitation_requests WHERE id IN (${eligiblePlaceholders})`, ...eligibleIds);
      deletedHeads += eligibleIds.length;
    }
    return { deleted_events: deletedEvents, deleted_heads: deletedHeads };
  });
}

// ---- reads

export async function getInvitationRequest(db, id) {
  const row = await db.get('SELECT * FROM invitation_requests WHERE id = ?', id);
  if (!row) throw notFound();
  return row;
}

export async function listInvitationRequests(db) {
  return db.all('SELECT * FROM invitation_requests ORDER BY requested_at, id');
}

export async function listInvitationRequestEvents(db, requestId) {
  return db.all('SELECT * FROM invitation_request_events WHERE request_id = ? ORDER BY version', requestId);
}
