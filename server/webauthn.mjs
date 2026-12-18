import { randomBytes, randomUUID } from 'node:crypto';
// Load the production verifier only when passkey functionality is invoked.
const library = () => import('@simplewebauthn/server');
import { createSession, tokenHash } from './auth.mjs';
import { recordAuthEvent, recordLoginFailure } from './auth-events.mjs';
import { RepositoryError } from './repository.mjs';

const invalid = () => new RepositoryError(401, 'Passkey verification failed.', 'INVALID_CREDENTIALS');
const validation = () => new RepositoryError(400, 'Invalid passkey request.', 'VALIDATION_ERROR');
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const fields = 'id, credential_id, name, transports, created_at, last_used_at';
const bool = value => value ? 1 : 0;
// A registration challenge is stored as `session:<session-uuid>:<sha256-hex>`.
// The session id rides inside the existing hash column because those columns are
// already applied and immutable: the prefix is a temporary transport for the
// binding, not a schema change. It can never collide with a bare digest, and the
// raw challenge is neither stored nor logged.
const binding = sessionId => `session:${sessionId}:`;
const digest = hash => {
  const end = hash.startsWith('session:') ? hash.indexOf(':', 'session:'.length) : -1;
  return end === -1 ? hash : hash.slice(end + 1);
};

export function createWebAuthn(db, {
  rpID = process.env.WEBAUTHN_RP_ID, origin = process.env.WEBAUTHN_ORIGIN,
  now = Date.now,
  // Policy value, not a legal claim: how recently the account holder confirmed
  // the password before enrolling or removing an authenticator.
  freshProofMs = 5 * 60 * 1000,
  registrationOptions = async options => (await library()).generateRegistrationOptions(options),
  authenticationOptions = async options => (await library()).generateAuthenticationOptions(options),
  verifyRegistration = async options => (await library()).verifyRegistrationResponse(options),
  verifyAuthentication = async options => (await library()).verifyAuthenticationResponse(options),
} = {}) {
  function config() {
    if (!rpID || !origin) throw new RepositoryError(503, 'Passkey authentication is not configured.', 'WEBAUTHN_NOT_CONFIGURED');
  }
  async function audit(tx, userId, event, outcome, context = {}) {
    await recordAuthEvent(tx, event, { ...context, userId, outcome, at: new Date(now()).toISOString() });
  }
  async function challenge(options, userId, kind, { unknown = false, sessionId = null } = {}) {
    const id = randomUUID(), at = now();
    const stored = unknown ? `unknown:${tokenHash(options.challenge)}`
      : sessionId ? binding(sessionId) + tokenHash(options.challenge) : tokenHash(options.challenge);
    await db.run(`INSERT INTO webauthn_challenges (id, user_id, kind, challenge_hash, expires_at, created_at)
      VALUES (?, ?, ?, ?, ?, ?)`, id, userId, kind, stored, new Date(at + 300000).toISOString(), new Date(at).toISOString());
    return { ...options, challenge_id: id };
  }
  async function consume(input, kind, userId, sessionId = null) {
    if (!input || typeof input.challenge_id !== 'string' || !uuid.test(input.challenge_id) ||
        !input.response || typeof input.response !== 'object' || typeof input.response.id !== 'string') throw validation();
    // Consumption commits before crypto verification, including on failed attempts.
    const at = new Date(now()).toISOString();
    const row = await db.get(`UPDATE webauthn_challenges SET used_at = ?
      WHERE id = ? AND kind = ? AND used_at IS NULL AND expires_at > ? RETURNING *`, at, input.challenge_id, kind, at);
    if (!row || (userId && row.user_id !== userId)) throw invalid();
    // A registration challenge belongs to one session: even the same user in
    // another session cannot consume it, and the failed attempt burns the row.
    if (kind === 'registration' && (!sessionId || !row.challenge_hash.startsWith(binding(sessionId)))) throw invalid();
    return row;
  }
  // A valid session is not proof of the account holder: a stolen cookie must not
  // enroll a new authenticator or remove an existing one. Callers re-check this
  // inside the write transaction, so a confirmation cannot lapse in flight.
  async function requireFreshProof(runner, user) {
    if (!user?.id || !user.session_id) throw new RepositoryError(401, 'A valid session is required.', 'AUTH_REQUIRED');
    const at = new Date(now()).toISOString();
    const session = await runner.get(`SELECT s.reauthenticated_at FROM sessions s
      JOIN users u ON u.id = s.user_id
      WHERE s.id = ? AND s.user_id = ? AND s.revoked_at IS NULL AND s.expires_at > ?
        AND u.disabled_at IS NULL AND u.restricted_at IS NULL`, user.session_id, user.id, at);
    if (!session) throw new RepositoryError(401, 'A valid session is required.', 'AUTH_REQUIRED');
    const reauthenticatedAt = session.reauthenticated_at ? new Date(session.reauthenticated_at).toISOString() : null;
    if (!reauthenticatedAt || Date.parse(at) - Date.parse(reauthenticatedAt) > freshProofMs) {
      throw new RepositoryError(403, 'Reauthenticate before managing passkeys.', 'REAUTHENTICATION_REQUIRED');
    }
    return reauthenticatedAt;
  }
  async function lockUser(tx, id, sessionId) {
    const user = await tx.get('UPDATE users SET id = id WHERE id = ? AND disabled_at IS NULL AND restricted_at IS NULL RETURNING *', id);
    if (!user) throw invalid();
    if (sessionId && !await tx.get(`SELECT id FROM sessions WHERE id = ? AND user_id = ?
      AND revoked_at IS NULL AND expires_at > ?`, sessionId, id, new Date(now()).toISOString())) {
      throw new RepositoryError(401, 'A valid session is required.', 'AUTH_REQUIRED');
    }
    return user;
  }
  return {
    async registrationOptions(user) {
      config();
      await requireFreshProof(db, user);
      const credentials = await db.all('SELECT credential_id, transports FROM webauthn_credentials WHERE user_id = ?', user.id);
      return challenge(await registrationOptions({ rpName: 'SiteAssistant', rpID,
        userID: Buffer.from(user.id), userName: user.email, attestationType: 'none',
        authenticatorSelection: { residentKey: 'preferred', userVerification: 'required' },
        excludeCredentials: credentials.map(c => ({ id: c.credential_id, transports: JSON.parse(c.transports) })),
      }), user.id, 'registration', { sessionId: user.session_id });
    },
    async registrationVerify(user, input, context) {
      config();
      try {
        await requireFreshProof(db, user);
        const row = await consume(input, 'registration', user.id, user.session_id);
        const result = await verifyRegistration({ response: input.response, expectedChallenge: value => tokenHash(value) === digest(row.challenge_hash),
          expectedOrigin: origin, expectedRPID: rpID, requireUserVerification: true });
        if (!result.verified || !result.registrationInfo?.userVerified) throw invalid();
        const info = result.registrationInfo, credential = info.credential, id = randomUUID();
        await db.transaction(async tx => {
          await lockUser(tx, user.id, user.session_id);
          // The confirmation is re-read under the lock: a stale session cannot ride
          // a challenge issued moments earlier through to the credential insert.
          await requireFreshProof(tx, user);
          await tx.run(`INSERT INTO webauthn_credentials
            (id, user_id, credential_id, public_key, sign_count, transports, aaguid, name, attestation_type,
             backup_eligible, backup_state, user_verified, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          id, user.id, credential.id, Buffer.from(credential.publicKey), credential.counter,
          JSON.stringify(credential.transports || []), info.aaguid || null, 'Passkey', info.fmt || null,
          bool(info.credentialDeviceType === 'multiDevice'), bool(info.credentialBackedUp), bool(info.userVerified), new Date(now()).toISOString());
          await audit(tx, user.id, 'webauthn.registration', 'success', context);
        });
        return { id, name: 'Passkey' };
      } catch (error) {
        await audit(db, user?.id ?? null, 'webauthn.registration', 'failure', context);
        if (error instanceof RepositoryError) throw error;
        throw invalid();
      }
    },
    async loginOptions(input = {}) {
      config();
      if (input.discoverable !== undefined && typeof input.discoverable !== 'boolean') throw validation();
      if (input.email !== undefined && (typeof input.email !== 'string' || !input.email.trim() || input.email.length > 254)) throw validation();
      if (!input.discoverable && !input.email) throw validation();
      const user = input.discoverable ? null : await db.get('SELECT id FROM users WHERE lower(email) = ? AND disabled_at IS NULL AND restricted_at IS NULL', input.email.trim().toLowerCase());
      const credentials = user ? await db.all('SELECT credential_id, transports FROM webauthn_credentials WHERE user_id = ?', user.id) : [];
      // Unknown accounts receive the same options shape; they cannot authenticate as another user.
      const allowCredentials = input.discoverable ? [] : credentials.length ? credentials.map(c => ({ id: c.credential_id, transports: JSON.parse(c.transports) }))
        : [{ id: randomBytes(32).toString('base64url') }];
      return challenge(await authenticationOptions({ rpID, userVerification: 'required', allowCredentials }),
        user?.id || null, 'authentication', { unknown: !input.discoverable && !user });
    },
    async loginVerify(input, context = {}) {
      config();
      let userId = null;
      try {
        const row = await consume(input, 'authentication');
        userId = row.user_id;
        const credential = await db.get('SELECT * FROM webauthn_credentials WHERE credential_id = ?', input.response.id);
        if (row.challenge_hash.startsWith('unknown:')) throw invalid();
        if (!credential || (row.user_id && credential.user_id !== row.user_id)) throw invalid();
        // Non-discoverable unknown-user requests must never become a login for another account.
        const handle = input.response.response?.userHandle;
        if (handle && handle !== Buffer.from(credential.user_id).toString('base64url')) throw invalid();
        if (!row.user_id && (!handle || handle !== Buffer.from(credential.user_id).toString('base64url'))) throw invalid();
        userId = credential.user_id;
        const result = await verifyAuthentication({ response: input.response,
          expectedChallenge: value => tokenHash(value) === row.challenge_hash, expectedOrigin: origin, expectedRPID: rpID,
          requireUserVerification: true, credential: { id: credential.credential_id, publicKey: new Uint8Array(credential.public_key),
            counter: Number(credential.sign_count), transports: JSON.parse(credential.transports) } });
        if (!result.verified || !result.authenticationInfo?.userVerified) throw invalid();
        const at = new Date(now());
        return await db.transaction(async tx => {
          const user = await lockUser(tx, userId);
          const updated = await tx.run(`UPDATE webauthn_credentials SET sign_count = ?, last_used_at = ?, backup_state = ?, user_verified = ?
            WHERE id = ? AND sign_count = ?`, result.authenticationInfo.newCounter, at.toISOString(), bool(result.authenticationInfo.credentialBackedUp), 1, credential.id, credential.sign_count);
          if (!updated.rowCount) throw invalid();
          const session = await createSession(tx, user, { ...context, at, method: 'webauthn', credentialId: credential.id });
          await audit(tx, userId, 'webauthn.authentication', 'success', context);
          return { ...session, assurance: 'passkey' };
        });
      } catch (error) {
        await db.transaction(async tx => {
          await audit(tx, userId, 'webauthn.authentication', 'failure', context);
          await recordLoginFailure(tx, error.code === 'VALIDATION_ERROR' ? 'invalid_request' : 'passkey_verification_failed',
            { ...context, userId, at: new Date(now()).toISOString(), method: 'webauthn' });
        });
        if (error instanceof RepositoryError) throw error;
        throw invalid();
      }
    },
    async credentials(user) {
      const rows = await db.all(`SELECT ${fields} FROM webauthn_credentials WHERE user_id = ? ORDER BY created_at, id`, user.id);
      return rows.map(row => ({ ...row, transports: JSON.parse(row.transports) }));
    },
    async manageCredential(user, id, input, context) {
      if (!uuid.test(id)) throw validation();
      if (input !== null && (typeof input?.name !== 'string' || !input.name.trim() || input.name.trim().length > 100)) throw validation();
      return db.transaction(async tx => {
        const lockedUser = await lockUser(tx, user.id, user.session_id);
        // Removal needs fresh proof of the account holder; renaming a credential
        // cannot lock anyone out, so a plain session keeps that ability.
        if (input === null) await requireFreshProof(tx, user);
        const credential = await tx.get('SELECT id FROM webauthn_credentials WHERE id = ? AND user_id = ?', id, user.id);
        if (!credential) throw new RepositoryError(404, 'Credential not found.', 'NOT_FOUND');
        if (input === null) {
          const credentials = await tx.all('SELECT id FROM webauthn_credentials WHERE user_id = ?', user.id);
          const usablePassword = lockedUser.password_algo === 'scrypt'
            && typeof lockedUser.password_hash === 'string' && lockedUser.password_hash.length > 0;
          if (credentials.length <= 1 && !usablePassword) {
            throw new RepositoryError(409, 'The last credential cannot be removed without a usable password.', 'LAST_CREDENTIAL');
          }
          await tx.run('DELETE FROM webauthn_credentials WHERE id = ?', id);
          await tx.run('UPDATE sessions SET revoked_at = ? WHERE credential_id = ? AND revoked_at IS NULL', new Date(now()).toISOString(), id);
        } else await tx.run('UPDATE webauthn_credentials SET name = ? WHERE id = ?', input.name.trim(), id);
        await audit(tx, user.id, input === null ? 'webauthn.delete' : 'webauthn.rename', 'success', context);
        return { id };
      });
    },
  };
}
