import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { hashPassword, tokenHash, verifyPassword, createSessionToken } from './auth.mjs';
import { fragmentLink } from './token-links.mjs';
import { DEMO_ROLE, RepositoryError } from './repository.mjs';
import { deliver, signupNotifyEmail, welcomeEmail, resetEmail, MailNotConfiguredError, MailRejectedError, MailOutcomeUnknownError } from './auth-mail.mjs';
import { recordAuthEvent } from './auth-events.mjs';
import { isDemoSandbox } from './demo-sandbox.mjs';

export const RESET_TTL = 30 * 60 * 1000;
export const RESET_PATH = '/api/auth/reset';
export const DECISION_TTL = 72 * 60 * 60 * 1000;
export const passwordResetLink = (publicUrl, token, language) => fragmentLink(RESET_PATH, publicUrl, {
  token, lang: language === 'it' ? 'it' : null,
});
// Invite-only access: the legacy public access-request flow is disabled in
// code. ACCESS_REQUESTS_OPEN is a legacy inert flag and cannot reopen it,
// regardless of its value, the notice state or any other configuration.
export function accessRequestsOpen() {
  return false;
}
const accessRequestsClosed = () => new RepositoryError(403,
  'Invite-only access: the public form is closed.',
  'ACCESS_REQUESTS_CLOSED');
// Every outbound link below is absolute. Without a configured public origin no
// link can be built, so the flow stops before any write or mail instead of
// falling back to a legacy host.
const publicUrlMissing = () => new RepositoryError(503,
  'Public links are unavailable: PUBLIC_URL is not configured on this installation.',
  'PUBLIC_URL_MISSING');
export function requirePublicUrl(publicUrl) {
  if (typeof publicUrl !== 'string' || !publicUrl.trim()) throw publicUrlMissing();
  return publicUrl;
}
const invalid = message => new RepositoryError(400, message, 'VALIDATION_ERROR');
const gone = () => new RepositoryError(410, 'This decision link is invalid, expired or has already been used.', 'LINK_EXPIRED');
const credentials = () => new RepositoryError(401, 'Invalid current password.', 'INVALID_CREDENTIALS');
export function normalizeEmail(value) {
  const email = typeof value === 'string' ? value.trim().toLowerCase() : '';
  if (email.length > 254 || !/^[^\s@<>\x00-\x1f\x7f]+@[^\s@<>\x00-\x1f\x7f]+\.[^\s@<>\x00-\x1f\x7f]+$/.test(email)) throw invalid('A valid email is required.');
  return email;
}
export async function requestSignup(db, email, { mailer, ownerEmail, publicUrl, language = null }) {
  if (!accessRequestsOpen()) throw accessRequestsClosed();
  requirePublicUrl(publicUrl);
  await db.transaction(async tx => {
    // Disabled identities are also reserved: self-service cannot reactivate them.
    if (await tx.get('SELECT id FROM users WHERE lower(email) = ?', email)) return;
    const token = randomBytes(32).toString('base64url');
    const result = await tx.run(`INSERT INTO signup_requests
      (id, email, decision_token_hash, status, requested_at, language)
      VALUES (?, ?, ?, 'pending', ?, ?) ON CONFLICT DO NOTHING`,
    randomUUID(), email, tokenHash(token), new Date().toISOString(), language);
    if (!result.rowCount) return;
    const url = new URL('/api/auth/request/decide', publicUrl);
    url.searchParams.set('token', token);
    await deliver(mailer, { to: ownerEmail, ...signupNotifyEmail({ email, reviewUrl: url.href }) });
  });
}

// Read-only validation shared by the review page and the transactional decision.
export async function readSignupRequest(db, token, at = new Date()) {
  if (!accessRequestsOpen()) throw accessRequestsClosed();
  if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(token)) throw gone();
  const hash = tokenHash(token);
  const row = await db.get('SELECT * FROM signup_requests WHERE decision_token_hash = ?', hash);
  const stored = row?.decision_token_hash || '0'.repeat(64);
  const valid = timingSafeEqual(Buffer.from(hash, 'hex'), Buffer.from(stored, 'hex'));
  if (!valid || !row || row.status !== 'pending' || Date.parse(row.requested_at) <= at.getTime() - DECISION_TTL) throw gone();
  return row;
}

export async function decideSignup(db, token, decision, { mailer, demoSandbox = isDemoSandbox(), publicUrl } = {}) {
  if (!accessRequestsOpen()) throw accessRequestsClosed();
  if (!['approve', 'reject'].includes(decision)) throw invalid('Decision must be approve or reject.');
  if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(token)) throw gone();
  requirePublicUrl(publicUrl);
  // Deliberately outside the global auth-mutation boundary
  // (server/auth-mutation-lock.mjs). The approve path creates an account and
  // demo-sandbox membership, but the decision is already elected by exactly
  // one winner through the conditional update below, and the transaction
  // must send mail (the welcome message) inside itself: dragging the global
  // boundary across mail delivery would serialize every authority mutation
  // behind the mail transport. The only grant here is demo membership on
  // demo-sandbox sites for a brand-new account, and any interleaving with
  // another authority mutation yields a valid serial outcome.
  return await db.transaction(async tx => {
    const at = new Date(), cutoff = new Date(at.getTime() - DECISION_TTL).toISOString();
    const row = await readSignupRequest(tx, token, at);
    // Conditional update locks the row and elects one winner across processes.
    const result = await tx.run(`UPDATE signup_requests SET status = ?, decided_at = ?
      WHERE id = ? AND status = 'pending' AND requested_at > ?`,
    decision === 'approve' ? 'approved' : 'rejected', at.toISOString(), row.id, cutoff);
    if (!result.rowCount) throw gone();
    if (decision === 'approve') {
      // No password is ever emailed. The account starts with an unusable hash;
      // the recipient sets one through a one-time link, same as password recovery.
      const password = randomBytes(32).toString('base64url');
      const user = await tx.get(`INSERT INTO users
        (id, email, name, password_hash, password_algo, created_at, password_change_required, demo_sandbox)
        VALUES (?, ?, ?, ?, 'scrypt', ?, true, ?) ON CONFLICT DO NOTHING RETURNING id`,
      randomUUID(), row.email, row.email, await hashPassword(password), at.toISOString(), demoSandbox);
      if (!user) throw gone();
      let sitesAssigned = 0;
      if (demoSandbox) {
        const assigned = await tx.run(`INSERT INTO site_members (site_id, user_id, role)
          SELECT id, ?, ? FROM sites WHERE demo_sandbox
          ON CONFLICT (site_id, user_id) DO NOTHING`, user.id, DEMO_ROLE);
        sitesAssigned = assigned.rowCount;
      }
      await recordAuthEvent(tx, 'signup.approved', {
        userId: user.id, at: at.toISOString(), detail: { sites_assigned: sitesAssigned },
      });
      const setToken = randomBytes(32).toString('base64url');
      await tx.run(`INSERT INTO password_resets (user_id, token_hash, expires_at) VALUES (?, ?, ?)
        ON CONFLICT (user_id) DO UPDATE SET token_hash = excluded.token_hash, expires_at = excluded.expires_at`,
      user.id, tokenHash(setToken), new Date(at.getTime() + RESET_TTL).toISOString());
      const setPasswordUrl = passwordResetLink(publicUrl, setToken, row.language);
      await deliver(mailer, { to: row.email, ...welcomeEmail({ setPasswordUrl: setPasswordUrl.href, language: row.language }) });
    }
    return decision;
  });
}

export async function changePassword(db, user, input, { token } = {}) {
  if (typeof input.current_password !== 'string' || input.current_password.length > 1024 ||
      typeof input.new_password !== 'string' || [...input.new_password].length < 12 || input.new_password.length > 1024 ||
      input.new_password === input.current_password) throw invalid('Use a different password with 12 to 1024 characters.');
  return await db.transaction(async tx => {
    // Serialize password writers and recheck session validity after obtaining the lock.
    const current = await tx.get('UPDATE users SET id = id WHERE id = ? AND disabled_at IS NULL AND restricted_at IS NULL RETURNING *', user.id);
    if (!current || !await tx.get(`SELECT id FROM sessions WHERE id = ? AND user_id = ?
      AND revoked_at IS NULL AND expires_at > ?`, user.session_id, user.id, new Date().toISOString())) {
      throw new RepositoryError(401, 'A valid session is required.', 'AUTH_REQUIRED');
    }
    if (current.password_algo !== 'scrypt' || !await verifyPassword(input.current_password, current.password_hash)) throw credentials();
    const at = new Date().toISOString();
    await tx.run("UPDATE users SET password_hash = ?, password_algo = 'scrypt', password_change_required = false WHERE id = ?", await hashPassword(input.new_password), user.id);
    // The current session rotates to a new bearer: the password change is itself
    // fresh proof of the account holder, and the cookie used before the change
    // stops matching a session immediately. The caller may supply a bearer it
    // already generated (the HTTP route does, so the value written to the cookie
    // never comes out of this password-handling function).
    const bearer = token ?? createSessionToken();
    await tx.run(`UPDATE sessions SET token_hash = ?, reauthenticated_at = ?
      WHERE id = ? AND user_id = ? AND revoked_at IS NULL`, tokenHash(bearer), at, user.session_id, user.id);
    await tx.run('UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND id <> ? AND revoked_at IS NULL', at, user.id, user.session_id);
    await tx.run('DELETE FROM password_resets WHERE user_id = ?', user.id);
    return { reauthenticated_at: at };
  });
}

const resetGone = () => new RepositoryError(410, 'This reset link is invalid, expired or has already been used.', 'RESET_LINK_EXPIRED');

async function auditReset(tx, userId, event, at) {
  await tx.run(`INSERT INTO auth_events (id, user_id, event, outcome, detail_json, created_at)
    VALUES (?, ?, ?, 'success', '{}', ?)`, randomUUID(), userId, event, at);
}

export function passwordResetCooldownSeconds(env = process.env) {
  const raw = env.PASSWORD_RESET_COOLDOWN_SECONDS;
  if (raw === undefined || raw === '') return 60;
  if (!/^\d+$/.test(raw)) throw new TypeError('PASSWORD_RESET_COOLDOWN_SECONDS must be a non-negative integer.');
  const seconds = Number(raw);
  if (!Number.isSafeInteger(seconds)) throw new TypeError('PASSWORD_RESET_COOLDOWN_SECONDS must be a non-negative integer.');
  return seconds;
}

const pendingResetDeliveries = new Set();
// Test/fixture barrier only: HTTP intentionally never awaits these deliveries.
export async function waitForPasswordResetDeliveries() {
  while (pendingResetDeliveries.size) await Promise.all([...pendingResetDeliveries]);
}

async function completePasswordResetDelivery(db, grant, mailer, publicUrl, email, language) {
  try {
    // The raw token exists only in this post-commit closure; only its hash was stored.
    const url = passwordResetLink(publicUrl, grant.token, language);
    await deliver(mailer, { to: email, ...resetEmail({ resetUrl: url.href, language }) });
    return;
  } catch (error) {
    const unknown = error instanceof MailOutcomeUnknownError;
    const code = unknown ? 'MAIL_OUTCOME_UNKNOWN'
      : error instanceof MailNotConfiguredError ? 'MAIL_NOT_CONFIGURED'
        : error instanceof MailRejectedError ? 'MAIL_REJECTED' : 'MAIL_UNAVAILABLE';
    // deliver() maps unexpected mailer exceptions to a definite pre-acceptance
    // failure. An unknown transport outcome instead keeps the potentially live grant.
    await db.transaction(async tx => {
      if (!unknown) await tx.run('DELETE FROM password_resets WHERE user_id = ? AND token_hash = ?', grant.userId, grant.tokenHash);
      await recordAuthEvent(tx, unknown ? 'password_reset.delivery_unknown' : 'password_reset.delivery_failed', {
        userId: grant.userId, outcome: unknown ? 'unknown' : 'failure', detail: { code },
      });
    });
  }
}

function schedulePasswordResetDelivery(db, grant, mailer, publicUrl, email, language) {
  const delivery = (async () => {
    // Start after the committed transaction, without making the HTTP response
    // wait for the bounded SMTP/relay transport or any outcome bookkeeping.
    await new Promise(resolve => queueMicrotask(resolve));
    try {
      await completePasswordResetDelivery(db, grant, mailer, publicUrl, email, language);
    } catch {
      // There is no synchronous response left to change. In particular, a closed
      // database during shutdown must not produce an unhandled background rejection.
    }
  })();
  pendingResetDeliveries.add(delivery);
  void delivery.then(() => pendingResetDeliveries.delete(delivery));
}

export async function forgotPassword(db, email, { mailer, publicUrl, language }) {
  requirePublicUrl(publicUrl);
  const cooldownMs = passwordResetCooldownSeconds() * 1000;
  const grant = await db.transaction(async tx => {
    const user = await tx.get('UPDATE users SET id = id WHERE lower(email) = ? AND disabled_at IS NULL AND restricted_at IS NULL RETURNING id', email);
    if (!user) return null;
    const at = new Date();
    const now = at.toISOString();
    const existing = await tx.get('SELECT expires_at FROM password_resets WHERE user_id = ?', user.id);
    if (existing) {
      const expiresAt = Date.parse(existing.expires_at);
      const issuedAt = expiresAt - RESET_TTL;
      // Repeated requests must not invalidate a freshly issued, still-valid link.
      if (expiresAt > at.getTime() && at.getTime() - issuedAt < cooldownMs) return null;
    }
    const token = randomBytes(32).toString('base64url');
    const hash = tokenHash(token);
    await tx.run(`INSERT INTO password_resets (user_id, token_hash, expires_at) VALUES (?, ?, ?)
      ON CONFLICT (user_id) DO UPDATE SET token_hash = excluded.token_hash, expires_at = excluded.expires_at`,
    user.id, hash, new Date(at.getTime() + RESET_TTL).toISOString());
    await auditReset(tx, user.id, 'password_reset.requested', now);
    return { userId: user.id, tokenHash: hash, token };
  });
  if (grant) schedulePasswordResetDelivery(db, grant, mailer, publicUrl, email, language);
}

export async function readPasswordReset(db, token) {
  if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(token)) throw resetGone();
  const row = await db.get(`SELECT r.user_id FROM password_resets r JOIN users u ON u.id = r.user_id
    WHERE r.token_hash = ? AND r.expires_at > ? AND u.disabled_at IS NULL AND u.restricted_at IS NULL`, tokenHash(token), new Date().toISOString());
  if (!row) throw resetGone();
  return row;
}

export async function confirmPasswordReset(db, token, password, confirmation) {
  const { user_id: userId } = await readPasswordReset(db, token);
  if (typeof password !== 'string' || [...password].length < 12 || password.length > 1024 || password !== confirmation) {
    throw new RepositoryError(400, 'Enter the same password in both fields, using 12 to 1024 characters.', 'RESET_PASSWORD_INVALID');
  }
  const encoded = await hashPassword(password);
  await db.transaction(async tx => {
    // Lock the account before consuming the token, in the same order as other password writers.
    const user = await tx.get('UPDATE users SET id = id WHERE id = ? AND disabled_at IS NULL AND restricted_at IS NULL RETURNING id', userId);
    if (!user) throw resetGone();
    const at = new Date().toISOString();
    const consumed = await tx.run('DELETE FROM password_resets WHERE user_id = ? AND token_hash = ? AND expires_at > ?', userId, tokenHash(token), at);
    if (!consumed.rowCount) throw resetGone();
    await tx.run("UPDATE users SET password_hash = ?, password_algo = 'scrypt', password_change_required = false WHERE id = ?", encoded, userId);
    await tx.run('UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL', at, userId);
    await auditReset(tx, userId, 'password_reset.completed', at);
  });
}

const escapeHtml = value => String(value).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
export function decisionPage(message, review) {
  const buttonStyle = 'font:inherit;padding:12px 20px;border:1px solid #126c57;border-radius:8px;cursor:pointer';
  const form = review ? `<dl><dt>Indirizzo email</dt><dd>${escapeHtml(review.email)}</dd><dt>Data e ora della richiesta (UTC)</dt><dd><time datetime="${escapeHtml(new Date(review.requested_at).toISOString())}">${escapeHtml(new Date(review.requested_at).toISOString())}</time></dd></dl><form method="post" action="/api/auth/request/decide"><input type="hidden" name="token" value="${escapeHtml(review.token)}"><div style="display:flex;flex-wrap:wrap;gap:12px"><button type="submit" name="decision" value="approve" style="${buttonStyle};background:#126c57;color:white">Approva</button><button type="submit" name="decision" value="reject" style="${buttonStyle};background:white;color:#126c57">Rifiuta</button></div></form>` : '';
  return `<!doctype html><html lang="${review ? 'it' : 'en'}"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>SiteAssistant</title><body style="background:#d1e7c0;color:#142c30;font-family:Arial,sans-serif;padding:24px"><main style="max-width:560px;margin:auto;background:white;padding:28px;border-radius:12px;overflow-wrap:anywhere"><h1 style="color:#126c57">SiteAssistant</h1><p>${escapeHtml(message)}</p>${form}</main></body></html>`;
}

const resetScript = `const main = document.querySelector('main');
const form = document.querySelector('form');
const alert = document.querySelector('#reset-message');
const key = 'sa-reset-token';
const state = main.dataset.state;
const read = () => { try { return sessionStorage.getItem(key) || ''; } catch { return ''; } };
const save = value => { try { value ? sessionStorage.setItem(key, value) : sessionStorage.removeItem(key); } catch { /* The hidden field still covers this rendering. */ } };
const source = new URL(location.href);
const fragment = new URLSearchParams(source.hash.slice(1));
const supplied = fragment.get('token') || source.searchParams.get('token') || '';
const terminal = state === 'done' || state === 'expired';
let token = terminal ? '' : supplied || read();
save(token);
if (source.hash || source.searchParams.has('token')) history.replaceState(null, '', source.pathname);
const language = fragment.get('lang') || source.searchParams.get('lang') || document.documentElement.lang;
if (language === 'it') {
  document.documentElement.lang = 'it';
  const italian = {
    title: 'Reimposta la password', password: 'Nuova password', confirmation: 'Conferma la nuova password',
    rule: 'Usa da 12 a 1024 caratteri.', invalid: 'Inserisci la stessa password in entrambi i campi, usando da 12 a 1024 caratteri.',
    expired: 'Il link non è valido, è scaduto o è già stato usato. Richiedi un nuovo link dalla pagina di accesso.',
  };
  document.querySelector('#reset-title').textContent = italian.title;
  if (form) {
    document.querySelector('#reset-password-label').textContent = italian.password;
    document.querySelector('#reset-confirmation-label').textContent = italian.confirmation;
    document.querySelector('#password-rule').textContent = italian.rule;
    form.querySelector('button').textContent = italian.title;
    form.elements.lang.value = 'it';
  }
  if (state === 'invalid') alert.textContent = italian.invalid;
  if (state === 'expired') alert.textContent = italian.expired;
  main.dataset.expired = italian.expired;
}
if (form) {
  form.elements.token.value = token;
  if (!token) { form.hidden = true; alert.textContent = main.dataset.expired; }
  const button = form.querySelector('button');
  form.addEventListener('submit', async event => {
    event.preventDefault();
    form.elements.token.value = token;
    const body = new URLSearchParams(new FormData(form));
    body.set('token', token);
    button.disabled = true;
    try {
      const response = await fetch(form.action, { method: 'POST', body, redirect: 'manual' });
      const page = new DOMParser().parseFromString(await response.text(), 'text/html');
      const nextState = page.querySelector('main')?.dataset.state;
      const message = page.querySelector('#reset-message')?.textContent || main.dataset.unavailable;
      if (response.ok && nextState === 'done') {
        token = '';
        save('');
        form.elements.token.value = '';
        form.hidden = true;
        alert.setAttribute('role', 'status');
      } else {
        if (response.status === 410 || response.status === 403) {
          token = '';
          save('');
          form.elements.token.value = '';
          form.hidden = true;
        }
        alert.setAttribute('role', 'alert');
      }
      main.dataset.state = nextState || state;
      alert.textContent = message;
    } catch {
      alert.setAttribute('role', 'alert');
      alert.textContent = main.dataset.unavailable;
    } finally {
      button.disabled = false;
    }
  });
}`;
export const resetScriptHash = createHash('sha256').update(resetScript).digest('base64');

export function resetPage(language, state) {
  const lang = language === 'it' ? 'it' : 'en';
  const copy = lang === 'it' ? {
    title: 'Reimposta la password', password: 'Nuova password', confirmation: 'Conferma la nuova password',
    rule: 'Usa da 12 a 1024 caratteri.', invalid: 'Inserisci la stessa password in entrambi i campi, usando da 12 a 1024 caratteri.',
    expired: 'Il link non è valido, è scaduto o è già stato usato. Richiedi un nuovo link dalla pagina di accesso.',
    done: 'Password aggiornata. Torna alla pagina di accesso per entrare con la nuova password.',
    limited: 'Troppi tentativi. Riprova più tardi.',
    unavailable: 'Reimpostazione temporaneamente non disponibile. Riprova più tardi.',
  } : {
    title: 'Reset your password', password: 'New password', confirmation: 'Confirm new password',
    rule: 'Use 12 to 1024 characters.', invalid: 'Enter the same password in both fields, using 12 to 1024 characters.',
    expired: 'This link is invalid, expired or has already been used. Request a new link from the sign-in page.',
    done: 'Password updated. Return to the sign-in page to use your new password.',
    limited: 'Too many attempts. Try again later.',
    unavailable: 'Password reset is temporarily unavailable. Try again later.',
  };
  const form = state === 'ready' || state === 'invalid' ? `<p id="password-rule">${copy.rule}</p><form method="post" action="${RESET_PATH}"><input type="hidden" name="token" value=""><input type="hidden" name="lang" value="${lang}"><label><span id="reset-password-label">${copy.password}</span><input type="password" name="password" required minlength="12" maxlength="1024" autocomplete="new-password" aria-describedby="password-rule"></label><label><span id="reset-confirmation-label">${copy.confirmation}</span><input type="password" name="confirmation" required minlength="12" maxlength="1024" autocomplete="new-password"></label><button type="submit">${copy.title}</button></form>` : '';
  return `<!doctype html><html lang="${lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>SiteAssistant | ${copy.title}</title><style>body{background:#d1e7c0;color:#142c30;font:1rem system-ui;margin:0;padding:1rem}main{max-width:32rem;margin:auto;background:white;padding:1.25rem;border-radius:.75rem}label{display:block;margin:1rem 0}input,button{box-sizing:border-box;min-height:44px;padding:.5rem;font:inherit}input[type=password]{display:block;width:100%}button{background:#126c57;color:white;border:0;border-radius:.5rem;padding-inline:1rem}</style></head><body><main data-state="${state}" data-expired="${escapeHtml(copy.expired)}" data-unavailable="${escapeHtml(copy.unavailable)}"><p>SiteAssistant</p><h1 id="reset-title">${copy.title}</h1><p id="reset-message" role="${state === 'done' ? 'status' : 'alert'}">${copy[state] ?? ''}</p>${form}</main><script>${resetScript}</script></body></html>`;
}
