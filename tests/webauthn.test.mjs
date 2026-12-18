import test from 'node:test';
import { randomUUID, randomBytes } from 'node:crypto';
import { createWebAuthn } from '../server/webauthn.mjs';
import { createSession, tokenHash } from '../server/auth.mjs';
import { openTestDb } from './helpers/db.mjs';
import { authFixture, requestListener } from './helpers/auth.mjs';
import { createServer } from '../server/http.mjs';

async function fixture(t, overrides = {}) {
  const database = await openTestDb(); t.after(database.close);
  const db = database.db;
  const { users, cookies } = await authFixture(db);
  let at = Date.now(), valid = true;
  // Direct API callers receive the authenticated user row, which carries the
  // issuing session: enrollment is bound to it and needs fresh proof.
  for (const role of Object.keys(users)) {
    users[role].session_id = (await db.get('SELECT id FROM sessions WHERE user_id = ?', users[role].id)).id;
  }
  const markFreshSession = (sessionId, ms = at) => db.run('UPDATE sessions SET reauthenticated_at = ? WHERE id = ?',
    new Date(ms).toISOString(), sessionId);
  const markFresh = (role = 'owner', ms = at) => markFreshSession(users[role].session_id, ms);
  const clearFresh = (role = 'owner') => db.run('UPDATE sessions SET reauthenticated_at = NULL WHERE id = ?', users[role].session_id);
  await markFresh();
  const credentialId = Buffer.from(randomUUID()).toString('base64url');
  const options = {
    registrationOptions: async opts => ({ challenge: randomBytes(32).toString('base64url'), user: { id: Buffer.from(opts.userID).toString('base64url') },
      authenticatorSelection: opts.authenticatorSelection, attestation: opts.attestationType, excludeCredentials: opts.excludeCredentials }),
    authenticationOptions: async opts => ({ challenge: randomBytes(32).toString('base64url'), ...opts }),
    rpID: 'example.invalid', origin: 'https://example.invalid', now: () => at,
    verifyRegistration: async args => {
      t.assert.equal(args.expectedRPID, 'example.invalid');
      t.assert.equal(args.expectedOrigin, 'https://example.invalid');
      t.assert.equal(args.requireUserVerification, true);
      t.assert.equal(await args.expectedChallenge(current.challenge), true);
      return { verified: valid, registrationInfo: { credential: { id: credentialId, publicKey: new Uint8Array([1, 2]), counter: 0, transports: ['internal'] },
        userVerified: true, credentialDeviceType: 'multiDevice', credentialBackedUp: true, fmt: 'none' } };
    },
    verifyAuthentication: async args => {
      t.assert.equal(args.requireUserVerification, true);
      t.assert.deepEqual([...args.credential.publicKey], [1, 2]);
      t.assert.deepEqual(args.credential.transports, ['internal']);
      t.assert.equal(await args.expectedChallenge(current.challenge), true);
      return { verified: valid, authenticationInfo: { newCounter: 1, userVerified: true, credentialBackedUp: true } };
    },
  };
  const api = createWebAuthn(db, Object.assign(options, overrides));
  let current;
  const registration = async () => {
    current = await api.registrationOptions(users.owner);
    return api.registrationVerify(users.owner, { challenge_id: current.challenge_id, response: { id: credentialId } });
  };
  // A second ordinary session for the same account: the registration challenge
  // must not move between sessions even when the account holder is the same.
  const newSession = async (user, role) => {
    const result = await createSession(db, user, { at: new Date(at), method: 'password' });
    const session = await db.get('SELECT id FROM sessions WHERE token_hash = ?', tokenHash(result.token));
    return { ...user, session_id: session.id, token: result.token, cookie: `sa_session=${result.token}` };
  };
  // A second synthetic credential for the account, cloned from an enrolled one.
  const addCredential = async from => {
    const id = randomUUID();
    await db.run(`INSERT INTO webauthn_credentials
      (id, user_id, credential_id, public_key, sign_count, transports, name, backup_eligible, backup_state, user_verified, created_at)
      SELECT ?, user_id, ?, public_key, sign_count, transports, name, backup_eligible, backup_state, user_verified, created_at
      FROM webauthn_credentials WHERE id = ?`, id, `second-${id}`, from);
    return id;
  };
  return { db, users, cookies, api, options, credentialId, registration, newSession, addCredential, markFresh, markFreshSession, clearFresh,
    setCurrent: value => { current = value; }, setValid: value => { valid = value; }, advance: ms => { at += ms; } };
}

test('registration stores hashed challenges, stable user handle, excludes credentials and audits success', async t => {
  const f = await fixture(t);
  const a = await f.api.registrationOptions(f.users.owner);
  const b = await f.api.registrationOptions(f.users.owner);
  t.assert.equal(a.user.id, b.user.id);
  t.assert.equal(a.authenticatorSelection.residentKey, 'preferred');
  t.assert.equal(a.authenticatorSelection.userVerification, 'required');
  t.assert.equal(a.attestation, 'none');
  const row = await f.db.get('SELECT * FROM webauthn_challenges WHERE id = ?', a.challenge_id);
  // The digest is prefixed with the issuing session so the challenge is session-bound.
  t.assert.equal(row.challenge_hash, `session:${f.users.owner.session_id}:${tokenHash(a.challenge)}`);
  t.assert.equal(Object.values(row).includes(a.challenge), false);
  t.assert.equal(Date.parse(row.expires_at) - Date.parse(row.created_at), 300000);
  await f.registration();
  const c = await f.api.registrationOptions(f.users.owner);
  t.assert.equal(c.excludeCredentials[0].id, f.credentialId);
  t.assert.equal((await f.db.get("SELECT * FROM auth_events WHERE event = 'webauthn.registration'")).outcome, 'success');
});

test('expired and replayed challenges fail and audit failures', async t => {
  const f = await fixture(t);
  const a = await f.api.registrationOptions(f.users.owner);
  f.advance(300000);
  await t.assert.rejects(() => f.api.registrationVerify(f.users.owner, { challenge_id: a.challenge_id, response: { id: f.credentialId } }), { code: 'INVALID_CREDENTIALS' });
  await f.markFresh();
  await f.registration();
  const used = await f.db.get("SELECT * FROM webauthn_challenges WHERE used_at IS NOT NULL");
  await t.assert.rejects(() => f.api.registrationVerify(f.users.owner, { challenge_id: used.id, response: { id: f.credentialId } }), { code: 'INVALID_CREDENTIALS' });
  t.assert.equal((await f.db.all("SELECT * FROM auth_events WHERE outcome = 'failure'")).length, 2);
});

test('login known, unknown and discoverable options; verified sessions have passkey assurance', async t => {
  const f = await fixture(t); await f.registration();
  await f.db.run("UPDATE users SET language = 'it', shared_demo = true WHERE id = ?", f.users.owner.id);
  const known = await f.api.loginOptions({ email: f.users.owner.email });
  const unknown = await f.api.loginOptions({ email: 'unknown@example.invalid' });
  const discoverable = await f.api.loginOptions({ discoverable: true });
  t.assert.equal(known.allowCredentials[0].id, f.credentialId);
  t.assert.equal(unknown.allowCredentials.length, 1);
  t.assert.deepEqual(discoverable.allowCredentials, []);
  f.setCurrent(known);
  const input = { challenge_id: known.challenge_id, response: { id: f.credentialId } };
  const context = { ip: '2001:db8:beef::1234', userAgent: 'Synthetic passkey agent' };
  const result = await f.api.loginVerify(input, context);
  t.assert.equal(result.assurance, 'passkey');
  t.assert.deepEqual(result.user, { id: f.users.owner.id, email: f.users.owner.email, name: f.users.owner.name, language: 'it', shared_demo: true });
  const session = await f.db.get('SELECT * FROM sessions WHERE token_hash = ?', tokenHash(result.token));
  t.assert.equal(session.assurance, 'passkey'); t.assert.equal(session.auth_method, 'webauthn');
  t.assert.equal(session.last_seen_at, session.created_at);
  t.assert.equal(session.ip, '2001:db8:beef::/48');
  const audits = await f.db.all(`SELECT event, user_id, created_at, ip FROM auth_events WHERE user_agent = ? ORDER BY event`, context.userAgent);
  t.assert.deepEqual(audits.map(e => [e.event, e.user_id, e.created_at, e.ip]), [
    ['login.success', f.users.owner.id, session.created_at, session.ip],
    ['webauthn.authentication', f.users.owner.id, session.created_at, session.ip],
  ]);
  t.assert.equal((await f.db.get('SELECT * FROM webauthn_credentials')).sign_count, 1);
  await t.assert.rejects(() => f.api.loginVerify(input), { code: 'INVALID_CREDENTIALS' });
});

test('malformed webauthn login JSON charges its limiter and audits once per window', async t => {
  const f = await fixture(t);
  const request = requestListener(createServer(f.db, { webauthn: f.options }));
  const ip = '192.0.2.60';
  const malformed = () => request('/api/auth/webauthn/login/verify', {
    method: 'POST', ip, rawBody: '{', headers: { 'content-type': 'application/json' },
  });
  for (let n = 0; n < 10; n++) {
    const response = await malformed();
    t.assert.equal(response.status, 400);
    t.assert.deepEqual(response.body, { error: 'Malformed JSON body.', code: 'INVALID_JSON' });
  }
  const limited = await malformed();
  t.assert.equal(limited.status, 429);
  t.assert.equal(limited.body.code, 'RATE_LIMITED');
  t.assert.match(limited.headers['retry-after'], /^\d+$/);
  t.assert.equal((await malformed()).status, 429);
  const events = await f.db.all("SELECT detail_json FROM auth_events WHERE event = 'login.failure'");
  const invalid = events.filter(row => JSON.parse(row.detail_json).reason === 'invalid_request');
  const blocked = events.filter(row => JSON.parse(row.detail_json).reason === 'rate_limited');
  t.assert.equal(invalid.length, 1);
  t.assert.deepEqual(JSON.parse(invalid[0].detail_json), { method: 'webauthn', reason: 'invalid_request' });
  t.assert.equal(blocked.length, 1);
  t.assert.deepEqual(JSON.parse(blocked[0].detail_json), { method: 'webauthn', reason: 'rate_limited' });
});

test('failed verification consumes challenge, audits failure and creates no session', async t => {
  const f = await fixture(t); await f.registration(); f.setValid(false);
  const a = await f.api.loginOptions({ email: f.users.owner.email }); f.setCurrent(a);
  const before = (await f.db.all('SELECT * FROM sessions')).length;
  await t.assert.rejects(() => f.api.loginVerify({ challenge_id: a.challenge_id, response: { id: f.credentialId } }), { code: 'INVALID_CREDENTIALS' });
  t.assert.equal((await f.db.all('SELECT * FROM sessions')).length, before);
  t.assert.ok((await f.db.get('SELECT * FROM webauthn_challenges WHERE id = ?', a.challenge_id)).used_at);
  t.assert.equal((await f.db.get("SELECT * FROM auth_events WHERE event = 'webauthn.authentication'")).outcome, 'failure');
  const failure = await f.db.get("SELECT user_id, detail_json FROM auth_events WHERE event = 'login.failure'");
  t.assert.equal(failure.user_id, f.users.owner.id);
  t.assert.deepEqual(JSON.parse(failure.detail_json), { method: 'webauthn', reason: 'passkey_verification_failed' });
});

test('sole credential deletion needs fresh proof and preserves password access', async t => {
  const f = await fixture(t); const credential = await f.registration();
  const request = requestListener(createServer(f.db, { webauthn: f.options }));
  await f.clearFresh();
  await t.assert.rejects(() => f.api.manageCredential(f.users.editor, credential.id, { name: 'New name' }), { code: 'NOT_FOUND' });
  await t.assert.rejects(() => f.api.manageCredential(f.users.owner, credential.id, { name: '' }), { code: 'VALIDATION_ERROR' });
  await f.api.manageCredential(f.users.owner, credential.id, { name: 'Test key' });
  t.assert.equal((await f.api.credentials(f.users.owner))[0].name, 'Test key');
  t.assert.equal((await f.api.credentials(f.users.owner))[0].public_key, undefined);
  await t.assert.rejects(() => f.api.manageCredential(f.users.owner, credential.id, null),
    { code: 'REAUTHENTICATION_REQUIRED', status: 403 });
  t.assert.equal((await f.api.credentials(f.users.owner)).length, 1);
  t.assert.equal((await f.db.all("SELECT * FROM auth_events WHERE event = 'webauthn.delete'")).length, 0);

  await f.markFresh();
  await f.api.manageCredential(f.users.owner, credential.id, null);
  t.assert.deepEqual(await f.api.credentials(f.users.owner), []);
  const audits = await f.db.all("SELECT * FROM auth_events WHERE event = 'webauthn.delete'");
  t.assert.equal(audits.length, 1); t.assert.equal(audits[0].outcome, 'success');
  const currentSession = await f.db.get('SELECT credential_id, revoked_at FROM sessions WHERE id = ?', f.users.owner.session_id);
  t.assert.equal(currentSession.credential_id, null); t.assert.equal(currentSession.revoked_at, null);
  const me = await request('/api/auth/me', { cookie: f.cookies.owner });
  t.assert.equal(me.status, 200); t.assert.equal(me.body.user.id, f.users.owner.id);
  const credentials = await request('/api/auth/credentials', { cookie: f.cookies.owner });
  t.assert.equal(credentials.status, 200); t.assert.deepEqual(credentials.body, []);
  const login = await request('/api/auth/login', { method: 'POST',
    body: { email: f.users.owner.email, password: 'Synthetic-test-password!' } });
  t.assert.equal(login.status, 200); t.assert.match(login.headers['set-cookie'], /HttpOnly/);
});

test('sole credential deletion refuses an unusable password fallback', async t => {
  const f = await fixture(t); const credential = await f.registration();
  const original = await f.db.get('SELECT password_algo, password_hash FROM users WHERE id = ?', f.users.owner.id);
  try {
    for (const [algorithm, hash] of [['unsupported-synthetic-algorithm', original.password_hash], ['scrypt', '']]) {
      await f.db.run('UPDATE users SET password_algo = ?, password_hash = ? WHERE id = ?', algorithm, hash, f.users.owner.id);
      await t.assert.rejects(() => f.api.manageCredential(f.users.owner, credential.id, null),
        { code: 'LAST_CREDENTIAL', status: 409 });
      t.assert.equal((await f.api.credentials(f.users.owner)).length, 1);
      t.assert.equal((await f.db.all("SELECT * FROM auth_events WHERE event = 'webauthn.delete'")).length, 0);
    }
  } finally {
    await f.db.run('UPDATE users SET password_algo = ?, password_hash = ? WHERE id = ?',
      original.password_algo, original.password_hash, f.users.owner.id);
  }
});

test('routes require real sessions, validate input and set login cookie only on success', async t => {
  const f = await fixture(t);
  const request = requestListener(createServer(f.db, { webauthn: f.options, authBypassUser: f.users.owner.email, allowAuthBypass: true }));
  for (const [path, method] of [['/api/auth/webauthn/register/options', 'POST'], ['/api/auth/webauthn/register/verify', 'POST'], ['/api/auth/credentials', 'GET'], [`/api/auth/credentials/${randomUUID()}`, 'PATCH'], [`/api/auth/credentials/${randomUUID()}`, 'DELETE']]) {
    t.assert.equal((await request(path, { method, body: {} })).status, 401);
  }
  t.assert.equal((await request('/api/auth/webauthn/login/options', { method: 'POST', body: { email: 2 } })).status, 400);
  t.assert.equal((await request('/api/auth/webauthn/register/verify', { method: 'POST', cookie: f.cookies.owner, body: {} })).status, 400);
  await f.registration();
  const a = await request('/api/auth/webauthn/login/options', { method: 'POST', body: { email: f.users.owner.email } }); f.setCurrent(a.body);
  const success = await request('/api/auth/webauthn/login/verify', { method: 'POST', body: { challenge_id: a.body.challenge_id, response: { id: f.credentialId } } });
  t.assert.equal(success.status, 200); t.assert.match(success.headers['set-cookie'], /HttpOnly/);
  const failure = await request('/api/auth/webauthn/login/verify', { method: 'POST', body: {} });
  t.assert.equal(failure.status, 400); t.assert.equal(failure.headers['set-cookie'], undefined);
});

test('discoverable login binds userHandle; unknown-email and wrong-user attempts fail', async t => {
  const f = await fixture(t); await f.registration();
  const discoverable = await f.api.loginOptions({ discoverable: true }); f.setCurrent(discoverable);
  const response = { id: f.credentialId, response: { userHandle: Buffer.from(f.users.owner.id).toString('base64url') } };
  t.assert.equal((await f.api.loginVerify({ challenge_id: discoverable.challenge_id, response })).user.id, f.users.owner.id);
  const unknown = await f.api.loginOptions({ email: 'unknown@example.invalid' }); f.setCurrent(unknown);
  await t.assert.rejects(() => f.api.loginVerify({ challenge_id: unknown.challenge_id, response }), { code: 'INVALID_CREDENTIALS' });
  const wrong = await f.api.loginOptions({ email: f.users.editor.email }); f.setCurrent(wrong);
  await t.assert.rejects(() => f.api.loginVerify({ challenge_id: wrong.challenge_id, response }), { code: 'INVALID_CREDENTIALS' });
});

test('failed registration cannot persist a credential or reuse its challenge', async t => {
  const f = await fixture(t); f.setValid(false);
  const a = await f.api.registrationOptions(f.users.owner); f.setCurrent(a);
  const input = { challenge_id: a.challenge_id, response: { id: f.credentialId } };
  await t.assert.rejects(() => f.api.registrationVerify(f.users.owner, input), { code: 'INVALID_CREDENTIALS' });
  t.assert.equal((await f.api.credentials(f.users.owner)).length, 0);
  f.setValid(true);
  await t.assert.rejects(() => f.api.registrationVerify(f.users.owner, input), { code: 'INVALID_CREDENTIALS' });
});

test('deletion with a remaining credential revokes its sessions and records audit', async t => {
  const f = await fixture(t); const first = await f.registration();
  const a = await f.api.loginOptions({ email: f.users.owner.email }); f.setCurrent(a);
  const login = await f.api.loginVerify({ challenge_id: a.challenge_id, response: { id: f.credentialId } });
  const second = randomUUID();
  await f.db.run(`INSERT INTO webauthn_credentials
    (id, user_id, credential_id, public_key, sign_count, transports, name, backup_eligible, backup_state, user_verified, created_at)
    SELECT ?, user_id, ?, public_key, sign_count, transports, name, backup_eligible, backup_state, user_verified, created_at
    FROM webauthn_credentials WHERE id = ?`, second, 'second-synthetic-key', first.id);
  await f.api.manageCredential(f.users.owner, first.id, null);
  t.assert.equal((await f.api.credentials(f.users.owner)).length, 1);
  t.assert.ok((await f.db.get('SELECT * FROM sessions WHERE token_hash = ?', tokenHash(login.token))).revoked_at);
  const audits = await f.db.all("SELECT * FROM auth_events WHERE event = 'webauthn.delete'");
  t.assert.equal(audits.length, 1); t.assert.equal(audits[0].outcome, 'success');
});

test('verification requires challenge_id separately from the browser response; expired login fails', async t => {
  const f = await fixture(t); await f.registration();
  const response = { id: f.credentialId };
  await t.assert.rejects(() => f.api.registrationVerify(f.users.owner, { response }), { code: 'VALIDATION_ERROR' });
  await t.assert.rejects(() => f.api.loginVerify({ response }), { code: 'VALIDATION_ERROR' });
  const options = await f.api.loginOptions({ email: f.users.owner.email });
  f.advance(300000);
  await t.assert.rejects(() => f.api.loginVerify({ challenge_id: options.challenge_id, response }), { code: 'INVALID_CREDENTIALS' });
});

test('public login verification is rate limited before consuming a challenge', async t => {
  const f = await fixture(t);
  const request = requestListener(createServer(f.db, { webauthn: f.options }));
  for (let i = 0; i < 10; i++) {
    t.assert.equal((await request('/api/auth/webauthn/login/verify', { method: 'POST', body: {} })).status, 400);
  }
  const blocked = await request('/api/auth/webauthn/login/verify', { method: 'POST', body: {} });
  t.assert.equal(blocked.status, 429);
  t.assert.equal(blocked.headers['set-cookie'], undefined);
});

test('registration verification rejects a session revoked while the challenge is in flight', async t => {
  const f = await fixture(t);
  const session = await f.db.get('SELECT id FROM sessions WHERE user_id = ?', f.users.owner.id);
  const user = { ...f.users.owner, session_id: session.id };
  const options = await f.api.registrationOptions(user);
  await f.db.run('UPDATE sessions SET revoked_at = ? WHERE id = ?', new Date().toISOString(), session.id);
  await t.assert.rejects(() => f.api.registrationVerify(user, { challenge_id: options.challenge_id, response: { id: f.credentialId } }), { code: 'AUTH_REQUIRED' });
  t.assert.equal((await f.api.credentials(user)).length, 0);
});

test('enrollment requires fresh proof for options and verification, and creates nothing otherwise', async t => {
  const f = await fixture(t);
  await f.clearFresh();
  await t.assert.rejects(() => f.api.registrationOptions(f.users.owner), { code: 'REAUTHENTICATION_REQUIRED', status: 403 });
  t.assert.equal((await f.db.all("SELECT * FROM webauthn_challenges WHERE kind = 'registration'")).length, 0);
  await f.markFresh();
  const options = await f.api.registrationOptions(f.users.owner); f.setCurrent(options);
  await f.clearFresh();
  const input = { challenge_id: options.challenge_id, response: { id: f.credentialId } };
  await t.assert.rejects(() => f.api.registrationVerify(f.users.owner, input), { code: 'REAUTHENTICATION_REQUIRED', status: 403 });
  t.assert.equal((await f.api.credentials(f.users.owner)).length, 0);
  // The refused attempt does not burn the challenge: it stays usable once the
  // account holder confirms the password again.
  t.assert.equal((await f.db.get('SELECT used_at FROM webauthn_challenges WHERE id = ?', options.challenge_id)).used_at, null);
  t.assert.equal((await f.db.get("SELECT * FROM auth_events WHERE event = 'webauthn.registration'")).outcome, 'failure');
  await f.markFresh();
  await f.api.registrationVerify(f.users.owner, input);
  t.assert.equal((await f.api.credentials(f.users.owner)).length, 1);
});

test('fresh proof expires after the configured window', async t => {
  const f = await fixture(t, { freshProofMs: 60000 });
  const options = await f.api.registrationOptions(f.users.owner); f.setCurrent(options);
  f.advance(60001);
  await t.assert.rejects(() => f.api.registrationVerify(f.users.owner, { challenge_id: options.challenge_id, response: { id: f.credentialId } }),
    { code: 'REAUTHENTICATION_REQUIRED' });
  t.assert.equal((await f.api.credentials(f.users.owner)).length, 0);
  // The challenge itself is still inside its five-minute lifetime.
  t.assert.equal((await f.db.get('SELECT used_at FROM webauthn_challenges WHERE id = ?', options.challenge_id)).used_at, null);
});

test('a registration challenge cannot be consumed from another session of the same user', async t => {
  const f = await fixture(t);
  const other = await f.newSession(f.users.owner);
  await f.markFreshSession(other.session_id);
  const options = await f.api.registrationOptions(f.users.owner); f.setCurrent(options);
  const input = { challenge_id: options.challenge_id, response: { id: f.credentialId } };
  await t.assert.rejects(() => f.api.registrationVerify(other, input), { code: 'INVALID_CREDENTIALS' });
  t.assert.equal((await f.api.credentials(f.users.owner)).length, 0);
  t.assert.ok((await f.db.get('SELECT used_at FROM webauthn_challenges WHERE id = ?', options.challenge_id)).used_at);
  await t.assert.rejects(() => f.api.registrationVerify(f.users.owner, input), { code: 'INVALID_CREDENTIALS' });
  t.assert.equal((await f.api.credentials(f.users.owner)).length, 0);
});

test('credential deletion requires fresh proof; renaming does not', async t => {
  const f = await fixture(t); const first = await f.registration(); await f.addCredential(first.id);
  await f.clearFresh();
  await f.api.manageCredential(f.users.owner, first.id, { name: 'Renamed without reauthentication' });
  await t.assert.rejects(() => f.api.manageCredential(f.users.owner, first.id, null), { code: 'REAUTHENTICATION_REQUIRED', status: 403 });
  t.assert.equal((await f.api.credentials(f.users.owner)).length, 2);
  await f.markFresh();
  await f.api.manageCredential(f.users.owner, first.id, null);
  t.assert.equal((await f.api.credentials(f.users.owner)).length, 1);
});

test('HTTP enrollment and sole deletion refuse stale proof and accept fresh proof', async t => {
  const f = await fixture(t);
  const request = requestListener(createServer(f.db, { webauthn: f.options }));
  const password = 'Synthetic-test-password!';
  // Reauthentication rotates the session bearer: keep the replacement cookie,
  // because the one that confirmed the password stops working immediately.
  const stepUp = async () => {
    const response = await request('/api/auth/reauthenticate',
      { method: 'POST', cookie: f.cookies.owner, body: { password } });
    if (response.headers['set-cookie']) f.cookies.owner = response.headers['set-cookie'].split(';')[0];
    return response;
  };
  await f.clearFresh();
  const refused = await request('/api/auth/webauthn/register/options', { method: 'POST', cookie: f.cookies.owner, body: {} });
  t.assert.equal(refused.status, 403); t.assert.equal(refused.body.code, 'REAUTHENTICATION_REQUIRED');
  t.assert.equal((await f.db.all("SELECT * FROM webauthn_challenges WHERE kind = 'registration'")).length, 0);
  t.assert.equal((await request('/api/auth/reauthenticate', { method: 'POST', cookie: f.cookies.owner, body: { password: 'wrong-password' } })).status, 401);
  t.assert.equal((await request('/api/auth/webauthn/register/options', { method: 'POST', cookie: f.cookies.owner, body: {} })).status, 403);
  t.assert.equal((await stepUp()).status, 200);
  const options = await request('/api/auth/webauthn/register/options', { method: 'POST', cookie: f.cookies.owner, body: {} });
  t.assert.equal(options.status, 200); f.setCurrent(options.body);
  const enrolled = await request('/api/auth/webauthn/register/verify', { method: 'POST', cookie: f.cookies.owner,
    body: { challenge_id: options.body.challenge_id, response: { id: f.credentialId } } });
  t.assert.equal(enrolled.status, 200);
  const [credential] = await f.api.credentials(f.users.owner);
  await f.clearFresh();
  const refusedDelete = await request(`/api/auth/credentials/${credential.id}`, { method: 'DELETE', cookie: f.cookies.owner });
  t.assert.equal(refusedDelete.status, 403); t.assert.equal(refusedDelete.body.code, 'REAUTHENTICATION_REQUIRED');
  t.assert.equal((await f.api.credentials(f.users.owner)).length, 1);
  t.assert.equal((await stepUp()).status, 200);
  const deleted = await request(`/api/auth/credentials/${credential.id}`, { method: 'DELETE', cookie: f.cookies.owner });
  t.assert.equal(deleted.status, 200); t.assert.equal(deleted.body.id, credential.id);
  t.assert.equal((await f.api.credentials(f.users.owner)).length, 0);
  const credentials = await request('/api/auth/credentials', { cookie: f.cookies.owner });
  t.assert.equal(credentials.status, 200); t.assert.deepEqual(credentials.body, []);
});
