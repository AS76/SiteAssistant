import { createHash, randomBytes, randomUUID, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { RepositoryError } from './repository.mjs';
import { recordAuthEvent, recordLoginFailure, truncateIp } from './auth-events.mjs';
import { withAuthMutation } from './auth-mutation-lock.mjs';

const derive = promisify(scrypt);
const N = 16384, r = 8, p = 1;
export const SESSION_TTL = 7 * 24 * 60 * 60 * 1000;
export const SESSION_IDLE_TTL = 12 * 60 * 60 * 1000;
export const SESSION_ACTIVITY_REFRESH_MS = 5 * 60 * 1000;
// Technical response cap for the own-session inventory. The API still reports
// the truthful live total and has_more, so a capped list never claims full
// coverage; the current session is ordered first and always included.
export const ACCOUNT_SESSION_LIMIT = 500;
const SESSION_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const tokenHash = token => createHash('sha256').update(token).digest('hex');
const unauthorized = () => new RepositoryError(401, 'A valid session is required.', 'AUTH_REQUIRED');
const sessionNotFound = () => new RepositoryError(404, 'Session not found.', 'SESSION_NOT_FOUND');
const sharedDemoSessions = () => new RepositoryError(403, 'Active sessions are unavailable for shared demo accounts.', 'SHARED_DEMO_SESSIONS');
const currentSessionLogout = () => new RepositoryError(409, 'Sign out to end the current session.', 'SESSION_CURRENT_LOGOUT_REQUIRED');
const flagEnabled = value => value === true || value === 1 || value === '1' || value === 't' || value === 'true';
const sharedDemoAccount = account => flagEnabled(account?.shared_demo) || flagEnabled(account?.demo_sandbox);
const activeAccountSql = `SELECT id, shared_demo, demo_sandbox FROM users
  WHERE id = ? AND disabled_at IS NULL AND restricted_at IS NULL`;

function sessionMethod(method, assurance) {
  if (method === 'webauthn' && assurance === 'passkey') return 'passkey';
  if (method === null || method === undefined || method === 'password') return 'password';
  return 'session';
}

// Stored User-Agent text is display metadata only: strip control characters,
// collapse whitespace and bound it to 120 code points.
function sessionUserAgentShort(value) {
  if (typeof value !== 'string') return '';
  const text = value.replace(/\p{Cc}/gu, ' ').replace(/\s+/gu, ' ').trim();
  const chars = [...text];
  return (chars.length > 120 ? chars.slice(0, 120).join('').trimEnd() : text);
}

// Sessions normally store truncateIp output already. Re-apply it defensively so
// even a legacy full address (or a stored IPv6 /48 prefix) is exposed only as a
// network prefix.
function sessionIpPrefix(value) {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  if (!text) return null;
  if (text.endsWith('/48')) {
    const base = truncateIp(text.slice(0, -3));
    if (!base) return null;
    if (!base.includes(':')) return base;
    return base.endsWith('/48') ? base : `${base}/48`;
  }
  return truncateIp(text);
}

export async function listAccountSessions(db, user) {
  if (!user?.id) throw unauthorized();
  const account = await db.get(activeAccountSql, user.id);
  if (!account) throw unauthorized();
  if (sharedDemoAccount(account)) throw sharedDemoSessions();
  if (!user.session_id) throw unauthorized();
  const now = Date.now();
  const at = new Date(now).toISOString();
  const idleCutoff = new Date(now - SESSION_IDLE_TTL).toISOString();
  const rows = await db.all(`SELECT id, created_at, expires_at, user_agent, ip, auth_method, assurance,
      CAST(COUNT(*) OVER () AS INTEGER) AS total
    FROM sessions
    WHERE user_id = ? AND revoked_at IS NULL AND expires_at > ?
      AND COALESCE(last_seen_at, created_at) > ?
    ORDER BY CASE WHEN id = ? THEN 0 ELSE 1 END, created_at DESC, id ASC
    LIMIT ?`, account.id, at, idleCutoff, user.session_id, ACCOUNT_SESSION_LIMIT);
  const total = rows.length ? Number(rows[0].total) : 0;
  const sessions = rows.map(row => {
    const userAgent = sessionUserAgentShort(row.user_agent);
    const ipPrefix = sessionIpPrefix(row.ip);
    return {
      id: row.id,
      current: row.id === user.session_id,
      method: sessionMethod(row.auth_method, row.assurance),
      created_at: row.created_at,
      expires_at: row.expires_at,
      ...(userAgent ? { user_agent_short: userAgent } : {}),
      ...(ipPrefix ? { ip_prefix: ipPrefix } : {}),
    };
  });
  return { sessions, total, has_more: total > sessions.length };
}

export async function revokeAccountSession(db, user, targetId, { ip, userAgent } = {}) {
  if (!user?.id) throw unauthorized();
  const candidate = typeof targetId === 'string' ? targetId.toLowerCase() : '';
  return await withAuthMutation(db, async tx => {
    // Existing lock order: the auth boundary first, then the user row, then the
    // session write and finally the auth_event whose user FK needs the user row.
    const account = await tx.get(`UPDATE users SET id = id
      WHERE id = ? AND disabled_at IS NULL AND restricted_at IS NULL
      RETURNING id, shared_demo, demo_sandbox`, user.id);
    if (!account) throw unauthorized();
    if (sharedDemoAccount(account)) throw sharedDemoSessions();
    if (!user.session_id) throw unauthorized();
    const now = Date.now();
    const at = new Date(now).toISOString();
    const idleCutoff = new Date(now - SESSION_IDLE_TTL).toISOString();
    const current = await tx.get(`SELECT id FROM sessions
      WHERE id = ? AND user_id = ? AND revoked_at IS NULL AND expires_at > ?
        AND COALESCE(last_seen_at, created_at) > ?`, user.session_id, account.id, at, idleCutoff);
    if (!current) throw unauthorized();
    if (!SESSION_UUID.test(candidate)) throw sessionNotFound();
    if (candidate === String(user.session_id).toLowerCase()) throw currentSessionLogout();
    const revoked = await tx.get(`UPDATE sessions SET revoked_at = ?
      WHERE id = ? AND user_id = ? AND revoked_at IS NULL AND expires_at > ?
        AND COALESCE(last_seen_at, created_at) > ?
      RETURNING id`, at, candidate, account.id, at, idleCutoff);
    if (!revoked || String(revoked.id).toLowerCase() !== candidate) throw sessionNotFound();
    await recordAuthEvent(tx, 'session.revoked', {
      userId: account.id, at, ip, userAgent, detail: { scope: 'other' },
    });
    return { id: revoked.id, revoked_at: at };
  });
}
export const publicUser = user => ({
  id: user.id, email: user.email, name: user.name, language: user.language, shared_demo: Boolean(user.shared_demo),
  ...(user.demo_sandbox ? { demo_sandbox: true } : {}),
});

export async function updateLanguage(db, userId, language) {
  const supported = ['it', 'en'];
  if (!supported.includes(language)) {
    throw new RepositoryError(400, 'Language must be it or en.', 'VALIDATION_ERROR');
  }
  const user = await db.get(`UPDATE users SET language = ?
    WHERE id = ? AND disabled_at IS NULL AND restricted_at IS NULL AND NOT shared_demo AND language IS DISTINCT FROM ?
    RETURNING id, email, name, language, shared_demo, demo_sandbox`, language, userId, language)
    ?? await db.get('SELECT id, email, name, language, shared_demo, demo_sandbox FROM users WHERE id = ? AND disabled_at IS NULL AND restricted_at IS NULL', userId);
  if (!user) throw unauthorized();
  if (user.shared_demo) throw new RepositoryError(409, 'Shared demo accounts cannot save a language preference.', 'SHARED_DEMO_PREFERENCE');
  return publicUser(user);
}

export async function hashPassword(password) {
  const salt = randomBytes(16).toString('hex');
  const hash = await derive(password, salt, 64, { N, r, p });
  return `scrypt$${N}$${r}$${p}$${salt}$${hash.toString('hex')}`;
}

export async function verifyPassword(password, encoded) {
  const parts = typeof encoded === 'string' ? encoded.split('$') : [];
  // This format's parameters are versioned in the prefix; reject unknown versions.
  if (parts.length !== 6 || parts[0] !== 'scrypt' || parts[1] !== String(N) ||
      parts[2] !== String(r) || parts[3] !== String(p) ||
      !/^[a-f0-9]{32}$/.test(parts[4]) || !/^[a-f0-9]{128}$/.test(parts[5])) return false;
  const actual = await derive(password, parts[4], 64, { N, r, p });
  return timingSafeEqual(actual, Buffer.from(parts[5], 'hex'));
}

// The bypass is a local-development tool with two independent gates: an explicit
// opt-in (`ALLOW_AUTH_BYPASS=1`) and an environment that is not protected. The
// protected-environment check runs first, because the opt-in cannot unlock it.
export function assertAuthBypassAllowed(authBypassUser = process.env.AUTH_BYPASS_USER || '', production = false,
  allowAuthBypass = process.env.ALLOW_AUTH_BYPASS === '1') {
  if (!authBypassUser.trim()) return;
  const environmentNames = [process.env.NODE_ENV, process.env.APP_ENV, process.env.RAILWAY_ENVIRONMENT_NAME, process.env.RAILWAY_ENVIRONMENT];
  if (production || environmentNames.some(name =>
    ['production', 'demo', 'staging'].includes(name?.trim().toLowerCase()))) {
    throw new Error('AUTH_BYPASS_USER is disabled in production, demo and staging.');
  }
  if (allowAuthBypass !== true) {
    throw new Error('AUTH_BYPASS_USER requires the explicit opt-in ALLOW_AUTH_BYPASS=1.');
  }
}

export function createLoginLimiter({ now = Date.now } = {}) {
  const failures = new Map();
  const audits = new Map();
  const windowMs = 15 * 60 * 1000;
  let lastSweep, lastAuditSweep;
  function sweep(at) {
    const cutoff = at - windowMs;
    // Retire idle keys without scanning the map on each login.
    if (lastSweep === undefined || at - lastSweep >= windowMs) {
      for (const [key, { times }] of failures) {
        if (times.at(-1) <= cutoff) failures.delete(key);
      }
      lastSweep = at;
    }
  }
  function rememberFailure(key, max, at, userId) {
    const recent = (failures.get(key)?.times || []).filter(time => time > at - windowMs);
    failures.set(key, { times: [...recent.slice(1 - max), at], userId });
  }
  function rateLimited(oldest, at, auditUserId, auditKey) {
    const retryAfter = Math.max(1, Math.ceil((oldest + windowMs - at) / 1000));
    const minutes = Math.max(1, Math.ceil(retryAfter / 60));
    const error = new RepositoryError(429, `Troppi tentativi di accesso. Riprova tra ${minutes} minuti.`, 'RATE_LIMITED');
    error.retryAfter = retryAfter;
    if (auditUserId !== undefined) error.auditUserId = auditUserId;
    error.auditKey = auditKey;
    return error;
  }
  return {
    check(ip, email) {
      const at = now(), cutoff = at - windowMs;
      sweep(at);
      const account = failures.get(`account:${email}`);
      const address = failures.get(`ip:${ip}`);
      const accountOldest = account?.times.at(-10) ?? -Infinity;
      const addressOldest = address?.times.at(-50) ?? -Infinity;
      const oldest = Math.max(accountOldest, addressOldest);
      if (oldest > cutoff) {
        const accountRecent = account?.times.at(-1) > cutoff;
        throw rateLimited(oldest, at,
          accountRecent ? account.userId : undefined,
          accountOldest > cutoff ? `account:${email}` : `ip:${ip}`);
      }
    },
    checkIp(ip) {
      const at = now(), cutoff = at - windowMs;
      sweep(at);
      const address = failures.get(`ip:${ip}`);
      const oldest = address?.times.at(-50) ?? -Infinity;
      if (oldest > cutoff) throw rateLimited(oldest, at, undefined, `ip:${ip}`);
    },
    fail(ip, email, userId) {
      const at = now();
      rememberFailure(`account:${email}`, 10, at, userId);
      rememberFailure(`ip:${ip}`, 50, at);
    },
    failIp(ip) {
      const at = now();
      rememberFailure(`ip:${ip}`, 50, at);
    },
    succeed(_ip, email) { failures.delete(`account:${email}`); },
    claimAudit(key) {
      const at = now();
      if (lastAuditSweep === undefined || at - lastAuditSweep >= windowMs) {
        const cutoff = at - windowMs;
        for (const [entry, last] of audits) {
          if (last <= cutoff) audits.delete(entry);
        }
        lastAuditSweep = at;
      }
      const last = audits.get(key);
      if (last !== undefined && at - last < windowMs) return false;
      audits.set(key, at);
      return true;
    },
  };
}

const pendingLogins = new WeakMap();
async function withLoginTurn(limiter, key, run) {
  let pending = pendingLogins.get(limiter);
  if (!pending) pendingLogins.set(limiter, pending = new Map());
  const previous = pending.get(key);
  const { promise, resolve } = Promise.withResolvers();
  pending.set(key, promise);
  try {
    // Each check sees the recorded outcome of the previous login for this key.
    await previous;
    return await run();
  } finally {
    if (pending.get(key) === promise) pending.delete(key);
    resolve();
  }
}

async function recordLoginError(db, error, {
  ip = '', userAgent = '', limiter, method = 'password', email = '', validEmail = false,
} = {}) {
  const reason = {
    VALIDATION_ERROR: 'invalid_request', INVALID_JSON: 'invalid_request',
    INVALID_CREDENTIALS: 'invalid_credentials', RATE_LIMITED: 'rate_limited',
  }[error.code];
  if (!reason) return;
  if (reason === 'invalid_request') {
    if (limiter?.claimAudit && !limiter.claimAudit(`invalid_request:ip:${ip}`)) return;
    const userId = validEmail
      ? (await db.get('SELECT id FROM users WHERE lower(email) = ?', email))?.id : undefined;
    await recordLoginFailure(db, reason, { userId, ip, userAgent, method });
    return;
  }
  if (reason === 'rate_limited') {
    const key = `rate_limited:${error.auditKey ?? `ip:${ip}`}`;
    if (limiter?.claimAudit && !limiter.claimAudit(key)) return;
    await recordLoginFailure(db, reason, { userId: error.auditUserId, ip, userAgent, method });
    return;
  }
  await recordLoginFailure(db, reason, { userId: error.auditUserId, ip, userAgent, method });
}

// Preserve the historical login contract: only empty/overlong/NUL identifiers
// are rejected here. Existing accounts may contain legacy characters (such as
// spaces) and must still be able to authenticate.
const validLoginEmail = email => email.length > 0 && email.length <= 254
  && !email.includes('\0');

async function loginInIpTurn(db, input, { ip = '', userAgent = '', limiter }) {
  const email = typeof input?.email === 'string' ? input.email.trim().toLowerCase() : '';
  const password = input?.password;
  const validEmail = validLoginEmail(email);
  try {
    if (!validEmail || typeof password !== 'string' || !password || password.length > 1024) {
      // Invalid shape is charged only to the IP bucket: no account key is derived
      // from an unverified identifier and no account row is read to charge it.
      limiter.checkIp(ip);
      limiter.failIp(ip);
      throw new RepositoryError(400, 'Valid email and password are required.', 'VALIDATION_ERROR');
    }
    return await withLoginTurn(limiter, `account:${email}`, () =>
      verifyLogin(db, email, password, { ip, userAgent, limiter }));
  } catch (error) {
    await recordLoginError(db, error, { ip, userAgent, limiter, method: 'password', email, validEmail });
    throw error;
  }
}

export async function login(db, input, { ip = '', userAgent = '', limiter }) {
  return await withLoginTurn(limiter, `ip:${ip}`, () =>
    loginInIpTurn(db, input, { ip, userAgent, limiter }));
}

// Body parsing happens before the IP turn: a stalled request body must not
// serialize or block other password logins from the same IP. Only the limiter
// check/failure accounting, audit claim and credential verification take turns.
export async function loginFromJson(db, readInput, { ip = '', userAgent = '', limiter } = {}) {
  let input;
  try {
    input = await readInput();
  } catch (error) {
    if (error.code !== 'INVALID_JSON') throw error;
    return await withLoginTurn(limiter, `ip:${ip}`, async () => {
      try {
        limiter.checkIp(ip);
        limiter.failIp(ip);
      } catch (limited) {
        await recordLoginError(db, limited, { ip, userAgent, limiter, method: 'password' });
        throw limited;
      }
      await recordLoginError(db, error, { ip, userAgent, limiter, method: 'password' });
      throw error;
    });
  }
  return await withLoginTurn(limiter, `ip:${ip}`, () =>
    loginInIpTurn(db, input, { ip, userAgent, limiter }));
}

async function verifyLogin(db, email, password, { ip, userAgent, limiter }) {
  limiter.check(ip, email);
  const user = await db.get('SELECT * FROM users WHERE lower(email) = ?', email);
  const invalid = () => {
    limiter.fail(ip, email, user?.id);
    const error = new RepositoryError(401, 'Invalid email or password.', 'INVALID_CREDENTIALS');
    error.auditUserId = user?.id;
    return error;
  };
  // Unknown accounts still incur one scrypt calculation, without creating a user.
  const encoded = user?.password_algo === 'scrypt' ? user.password_hash
    : `scrypt$${N}$${r}$${p}$${'0'.repeat(32)}$${'0'.repeat(128)}`;
  const valid = await verifyPassword(password, encoded);
  if (!valid || !user || user.disabled_at || user.restricted_at) throw invalid();
  const at = new Date();
  let result;
  try {
    result = await withAuthMutation(db, async tx => {
      // A reset may finish while scrypt runs: the auth boundary serializes
      // session creation with password writers and deactivation, and the user
      // row lock is defense in depth so an old credential cannot resurrect a
      // revoked login. An expired ledger access is refused here as well, so
      // the expiry is checked against the locked row at the instant the
      // session would be created.
      const current = await tx.get(`UPDATE users SET id = id
        WHERE id = ? AND password_hash = ? AND disabled_at IS NULL AND restricted_at IS NULL
          AND (access_expires_at IS NULL OR access_expires_at > ?) RETURNING *`,
      user.id, user.password_hash, at.toISOString());
      if (!current) throw invalid();
      return createSession(tx, current, { ip, userAgent, at, method: 'password' });
    });
  } catch (error) {
    // The answer stays the generic INVALID_CREDENTIALS one, so nothing about
    // the account is revealed, but a login refused because the ledger access
    // has expired is recorded for audit. The event is written after the
    // transaction that refused the session has rolled back.
    if (error?.code === 'INVALID_CREDENTIALS' && await accessExpired(db, user.id, at)) {
      await recordAuthEvent(db, 'login.blocked_access_expired', {
        userId: user.id, at: at.toISOString(), ip, userAgent, outcome: 'failure',
      });
    }
    throw error;
  }
  limiter.succeed(ip, email);
  return result;
}

// An otherwise active account (not disabled, not restricted) whose ledger
// access expiry has passed at `at`.
async function accessExpired(db, userId, at) {
  return Boolean(await db.get(`SELECT id FROM users
    WHERE id = ? AND disabled_at IS NULL AND restricted_at IS NULL
      AND access_expires_at IS NOT NULL AND access_expires_at <= ?`, userId, at.toISOString()));
}

// The bearer of a session is a random opaque value: it is generated here, at the
// boundary that owns credentials, and handed to whoever writes it into a cookie.
// Nothing derives it from a password or from any other user-supplied secret.
export function createSessionToken() {
  return randomBytes(32).toString('base64url');
}

export async function createSession(tx, user, { ip, userAgent = '', at, method, credentialId }) {
  // No session is opened for an account whose ledger access has expired. Each
  // caller passes the account row it has just locked and re-read
  // (`RETURNING *`), so the expiry is the one in force at this instant; a row
  // that does not carry the column (the account created by the activation
  // itself) keeps the previous behaviour.
  const expiry = user?.access_expires_at;
  if (expiry && new Date(expiry).getTime() <= at.getTime()) {
    throw new RepositoryError(401, 'Invalid email or password.', 'INVALID_CREDENTIALS');
  }
  const token = createSessionToken();
  const timestamp = at.toISOString();
  await tx.run(`INSERT INTO sessions (id, user_id, token_hash, created_at, expires_at, user_agent, ip,
    auth_method, assurance, last_seen_at, credential_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  randomUUID(), user.id, tokenHash(token), timestamp, new Date(at.getTime() + SESSION_TTL).toISOString(),
  userAgent.slice(0, 1000), truncateIp(ip), credentialId ? 'webauthn' : null,
  credentialId ? 'passkey' : null, timestamp, credentialId ?? null);
  await recordAuthEvent(tx, 'login.success', { userId: user.id, at: timestamp, ip, userAgent, detail: { method } });
  return { token, user: publicUser(user) };
}

export function isSecureRequest(request, { production = false } = {}) {
  if (production === true || request.socket?.encrypted === true) return true;
  const peer = request.socket?.remoteAddress || '';
  // Traefik runs on the same host: trust only loopback. Widening this requires an explicit CIDR.
  const loopback = peer === '::1' || peer.toLowerCase() === '::ffff:127.0.0.1' ||
    /^127(?:\.(?:0|[1-9]\d{0,2})){3}$/.test(peer) && peer.split('.').every(part => Number(part) <= 255);
  const proto = request.headers?.['x-forwarded-proto'];
  return loopback && typeof proto === 'string' && proto.split(',')[0].trim().toLowerCase() === 'https';
}

export function sessionCookie(token, { production = process.env.NODE_ENV === 'production', secure = false, clear = false } = {}) {
  return `sa_session=${clear ? '' : token}; Path=/api; HttpOnly; SameSite=Lax; Max-Age=${clear ? 0 : SESSION_TTL / 1000}${production || secure ? '; Secure' : ''}`;
}

export async function authenticate(db, cookie = '', { ip, userAgent } = {}) {
  const tokens = cookie.split(';').map(part => part.trim()).filter(part => part.startsWith('sa_session='));
  if (tokens.length !== 1) throw unauthorized();
  const token = tokens[0].slice('sa_session='.length);
  if (!/^[A-Za-z0-9_-]{43}$/.test(token)) throw unauthorized();
  const now = Date.now();
  const at = new Date(now).toISOString();
  const hash = tokenHash(token);
  const row = await db.get(`SELECT u.*, s.id AS session_id,
      s.created_at AS session_created_at, s.last_seen_at AS session_last_seen_at
    FROM sessions s JOIN users u ON u.id = s.user_id
    WHERE s.token_hash = ? AND s.revoked_at IS NULL AND s.expires_at > ? AND u.disabled_at IS NULL AND u.restricted_at IS NULL
      AND (u.access_expires_at IS NULL OR u.access_expires_at > ?)`,
  hash, at, at);
  if (row) {
    const { session_created_at: createdAt, session_last_seen_at: lastSeenAt, ...user } = row;
    const activityValue = lastSeenAt === null || lastSeenAt === undefined ? createdAt : lastSeenAt;
    const activityAt = activityValue === null || activityValue === undefined || activityValue === ''
      ? null : Date.parse(activityValue);
    if (activityAt === null || !Number.isFinite(activityAt) || now - activityAt >= SESSION_IDLE_TTL) {
      // The conditional marker write elects one idle-expiry event. It also
      // prevents a later absolute-expiry attempt from recording a second one.
      await withAuthMutation(db, async tx => {
        const session = await tx.get(`UPDATE sessions SET expiry_logged_at = ? WHERE id = ?
          AND revoked_at IS NULL AND expires_at > ? AND expiry_logged_at IS NULL RETURNING user_id`,
        at, row.session_id, at);
        if (session) await recordAuthEvent(tx, 'session.expired', { userId: session.user_id, at, ip, userAgent });
      });
      throw unauthorized();
    }
    if (now - activityAt >= SESSION_ACTIVITY_REFRESH_MS) {
      // Returning this request follows the existing concurrency semantics: a
      // concurrent logout or account lifecycle change can win the conditional
      // update without turning this already-authenticated read into a write.
      await withAuthMutation(db, async tx => {
        await tx.run(`UPDATE sessions SET last_seen_at = ? WHERE id = ?
          AND revoked_at IS NULL AND expires_at > ?
          AND (last_seen_at IS NULL OR last_seen_at <= ?)`,
        at, row.session_id, at, new Date(now - SESSION_ACTIVITY_REFRESH_MS).toISOString());
      });
    }
    return user;
  }

  const expired = await db.get(`SELECT id FROM sessions WHERE token_hash = ?
    AND revoked_at IS NULL AND expires_at <= ? AND expiry_logged_at IS NULL`, hash, at);
  if (expired) {
    // The session write comes before the auth_event whose user FK needs a
    // key-share on users: take the auth boundary first so this cannot deadlock
    // with deactivation's user → session order.
    await withAuthMutation(db, async tx => {
      const session = await tx.get(`UPDATE sessions SET expiry_logged_at = ? WHERE id = ?
        AND revoked_at IS NULL AND expires_at <= ? AND expiry_logged_at IS NULL RETURNING user_id`, at, expired.id, at);
      if (session) await recordAuthEvent(tx, 'session.expired', { userId: session.user_id, at, ip, userAgent });
    });
  }
  throw unauthorized();
}

// Step-up authentication for actions that must confirm the account holder.
// The session keeps the instant, so a later request can require a recent check.
// The confirmation also rotates the bearer of the current session: the cookie in
// use stops matching a session immediately. The caller may supply a bearer it
// already generated, so the value written to the cookie never comes out of this
// password-handling function; without one, a fresh random bearer is generated.
export async function reauthenticate(db, user, input, { ip = '', userAgent = '', limiter, token } = {}) {
  if (!user?.id || !user.session_id) throw unauthorized();
  const password = input?.password;
  if (typeof password !== 'string' || !password || password.length > 1024) {
    throw new RepositoryError(400, 'A password is required.', 'VALIDATION_ERROR');
  }
  const email = String(user.email || '').toLowerCase();
  limiter?.check(ip, email);
  const account = await db.get('SELECT password_hash, password_algo, disabled_at, restricted_at FROM users WHERE id = ?', user.id);
  const valid = account && account.password_algo === 'scrypt' && !account.disabled_at && !account.restricted_at
    && await verifyPassword(password, account.password_hash);
  if (!valid) {
    limiter?.fail(ip, email, user.id);
    await recordAuthEvent(db, 'reauthentication.failure', { userId: user.id, ip, userAgent, outcome: 'failure' });
    throw new RepositoryError(401, 'Password confirmation failed.', 'REAUTHENTICATION_FAILED');
  }
  const at = new Date().toISOString();
  const bearer = token ?? createSessionToken();
  const session = await db.get(`UPDATE sessions SET reauthenticated_at = ?, token_hash = ?
    WHERE id = ? AND user_id = ? AND revoked_at IS NULL AND expires_at > ? RETURNING id`,
  at, tokenHash(bearer), user.session_id, user.id, at);
  if (!session) throw unauthorized();
  limiter?.succeed(ip, email);
  await recordAuthEvent(db, 'reauthentication.success', { userId: user.id, at, ip, userAgent });
  return { reauthenticated_at: at };
}

export async function logout(db, user, { ip, userAgent }) {
  const at = new Date().toISOString();
  // Same lock order as expired-session logging: the auth boundary precedes the
  // session update and the auth_event's user FK reference.
  await withAuthMutation(db, async tx => {
    const session = await tx.get(`UPDATE sessions SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL
      RETURNING user_id`, at, user.session_id);
    if (session) await recordAuthEvent(tx, 'logout', { userId: session.user_id, at, ip, userAgent });
  });
}

export async function memberships(db, userId) {
  return await db.all('SELECT site_id, role FROM accessible_site_members WHERE user_id = ? ORDER BY site_id', userId);
}
