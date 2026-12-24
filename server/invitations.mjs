import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { createSession, hashPassword, tokenHash } from './auth.mjs';
import { recordAuthEvent } from './auth-events.mjs';
import { deliver, invitationEmail, MailNotConfiguredError, MailOutcomeUnknownError, MailRejectedError } from './auth-mail.mjs';
import { privacyNoticeUrl } from './privacy-notice.mjs';
import { insertNoticeAcknowledgement } from './privacy-notices.mjs';
import { withAuthMutation } from './auth-mutation-lock.mjs';
import { canManageInvitations } from './admin.mjs';
import { DEMO_ROLE, RepositoryError, ROLES } from './repository.mjs';
import { normalizeEmail, requirePublicUrl } from './signup.mjs';
import { fragmentLink, INVITATION_AND_DECISION_TTL } from './token-links.mjs';

export const ACTIVATION_PATH = '/attiva';
const escapeAttribute = value => String(value).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const invitationTtl = INVITATION_AND_DECISION_TTL;
const tokenPattern = /^[A-Za-z0-9_-]{43}$/;
const idPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
// acceptance_* records the transport accepting the message; delivered_at is
// legacy and is never written here, because delivery needs a bounce flow.
const metadata = 'id, email, created_at, expires_at, locale, delivery_status, delivery_attempts, delivered_at, last_delivery_error, acceptance_state, acceptance_phase, acceptance_message_id, acceptance_at';
const pending = 'used_at IS NULL AND revoked_at IS NULL';
const notFound = () => new RepositoryError(404, 'Pending invitation not found.', 'INVITATION_NOT_FOUND');
const forbidden = () => new RepositoryError(403, 'Invitation management permission is required.', 'FORBIDDEN');

// Current active owner scope for a site-bound invitation: the view already
// excludes disabled/restricted accounts and non-active memberships. Callers
// combine it with canManageInvitations so a live grant alone is never enough.
async function activeOwnerSite(tx, siteId, userId) {
  return tx.get(`SELECT s.demo_sandbox FROM sites s
    JOIN accessible_site_members m ON m.site_id = s.id
    WHERE s.id = ? AND m.user_id = ? AND m.role = 'owner'`, siteId, userId);
}
const invitationsClosed = () => new RepositoryError(403,
  'Creating invitations is disabled by this installation\'s INVITATIONS_OPEN switch. Set INVITATIONS_OPEN=1 to allow new invitations.',
  'INVITATIONS_CLOSED');

// A closed switch is the default. Read the environment at call time so a test
// can open and close the gate without leaving process-wide state behind.
export function invitationsOpen(env = process.env) {
  const value = String(env.INVITATIONS_OPEN ?? '').trim().toLowerCase();
  return value === '1' || value === 'true';
}

function assertInvitationsOpen() {
  if (!invitationsOpen()) throw invitationsClosed();
}

const copy = {
  en: {
    title: 'Activate account', heading: 'Choose your password', hint: 'Use 12 to 1024 characters.',
    password: 'Password', confirmation: 'Confirm password',
    privacy: 'Privacy notice: how we handle your data',
    acknowledge: 'I confirm I have read the privacy notice.',
    javascript: 'Enable JavaScript to activate your account.',
    INVITATION_UNAVAILABLE: 'Ask your administrator for a new invitation.',
    PRIVACY_NOTICE_UNAVAILABLE: 'Activation is unavailable until the privacy notice is approved and published. Ask your administrator for a new invitation once it is available.',
    PRIVACY_NOTICE_CHANGED: 'The privacy notice changed after this page was opened. Reload the activation page, review the current notice and confirm again. Your invitation has not been used.',
    PUBLIC_URL_MISMATCH: 'This link was built on a different address than the one configured for this installation. Ask for a new invitation.',
    INVITATION_PASSWORD_INVALID: 'Enter the same password in both fields, using 12 to 1024 characters.',
    FORBIDDEN: 'Open the invitation link to activate your account.',
    RATE_LIMITED: 'Too many attempts. Try again later.',
    INVALID_FORM: 'The form is invalid. Open the invitation link and try again.',
    INTERNAL_ERROR: 'Activation is temporarily unavailable. Try again later.',
  },
  it: {
    title: 'Attiva account', heading: 'Scegli la password', hint: 'Usa da 12 a 1024 caratteri.',
    password: 'Password', confirmation: 'Conferma password',
    privacy: 'Informativa privacy: come trattiamo i dati',
    acknowledge: 'Dichiaro di aver preso visione dell’informativa privacy.',
    javascript: 'Attiva JavaScript per attivare il tuo account.',
    INVITATION_UNAVAILABLE: 'Chiedi un nuovo invito all’amministratore.',
    PRIVACY_NOTICE_UNAVAILABLE: 'L’attivazione non è disponibile finché l’informativa privacy non è approvata e pubblicata. Chiedi un nuovo invito all’amministratore quando sarà disponibile.',
    PRIVACY_NOTICE_CHANGED: 'L’informativa privacy è cambiata dopo l’apertura di questa pagina. Ricarica la pagina di attivazione, rileggi l’informativa attuale e conferma di nuovo. Il tuo invito non è stato utilizzato.',
    PUBLIC_URL_MISMATCH: 'Questo link è stato creato su un indirizzo diverso da quello configurato per questa installazione. Chiedi un nuovo invito.',
    INVITATION_PASSWORD_INVALID: 'Inserisci la stessa password in entrambi i campi, usando da 12 a 1024 caratteri.',
    FORBIDDEN: 'Apri il link di invito per attivare l’account.',
    RATE_LIMITED: 'Troppi tentativi. Riprova più tardi.',
    INVALID_FORM: 'Il modulo non è valido. Apri il link di invito e riprova.',
    INTERNAL_ERROR: 'L’attivazione non è disponibile al momento. Riprova più tardi.',
  },
};

export function invitationMessage(locale, code) {
  const strings = locale === 'it' ? copy.it : copy.en;
  return strings[code] ?? strings.INTERNAL_ERROR;
}

function gone(locale = 'en') {
  const code = 'INVITATION_UNAVAILABLE';
  return Object.assign(new RepositoryError(410, invitationMessage(locale, code), code), { locale });
}

async function auditInvitation(tx, actor, event, id, at, { outcome = 'success', ...detail } = {}) {
  await tx.run(`INSERT INTO auth_events (id, user_id, event, outcome, detail_json, created_at)
    VALUES (?, ?, ?, ?, ?, ?)`, randomUUID(), actor, event, outcome,
  JSON.stringify({ invitation_id: id, ...(actor === null ? { source: 'cli' } : {}), ...detail }), at);
}

function normalizeLocale(value) {
  const locale = typeof value === 'string' ? value.trim().toLowerCase() : value;
  if (locale === undefined || locale === null || locale === '') return 'en';
  if (locale === 'it' || locale === 'en') return locale;
  throw new RepositoryError(400, 'Locale must be it or en.', 'INVITATION_LOCALE_INVALID');
}

function deliveryUrl(mailer, publicUrl) {
  requirePublicUrl(publicUrl);
  if (typeof mailer !== 'function') throw new MailNotConfiguredError();
  mailer.assertConfigured?.();
  const url = new URL(ACTIVATION_PATH, publicUrl);
  if (url.protocol !== 'https:') throw new Error('Invitations require an HTTPS public URL.');
  return url;
}

async function insertInvitation(tx, { email, created_by, locale, site_id, site_role }, hash, now) {
  const at = now.toISOString();
  const expiresAt = new Date(now.getTime() + invitationTtl).toISOString();
  const row = await tx.get(`INSERT INTO invitations (id, email, token_hash, created_by, created_at, expires_at, locale, site_id, site_role)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (email) WHERE ${pending} DO NOTHING RETURNING id`,
  randomUUID(), email, hash, created_by, at, expiresAt, locale, site_id, site_role);
  // The insert can wait for concurrent activation. Check the account after it.
  if (await tx.get('SELECT id FROM users WHERE lower(email) = ?', email)) {
    throw new RepositoryError(409, 'An account already exists for this email.', 'ACCOUNT_EXISTS');
  }
  if (!row) throw new RepositoryError(409, 'Revoke the pending invitation before inviting again.', 'INVITATION_EXISTS');
  return row.id;
}

async function sendInvitation(db, id, token, url, mailer, actor, { retryFrom, context } = {}) {
  const hash = tokenHash(token);
  const claimed = await withAuthMutation(db, async tx => {
    const at = new Date().toISOString();
    const row = await tx.get(`UPDATE invitations SET delivery_status = 'pending', delivery_attempts = delivery_attempts + 1,
      token_hash = ?, last_delivery_error = NULL, acceptance_state = 'pending', acceptance_phase = NULL,
      acceptance_message_id = NULL, acceptance_at = NULL
      WHERE id = ? AND ${pending} AND expires_at > ? AND ${retryFrom !== undefined
        ? "delivery_status = 'failed' AND delivery_attempts = ?"
        : "delivery_status = 'pending' AND delivery_attempts = 0 AND token_hash = ?"}
      RETURNING email, locale, delivery_attempts`, hash, id, at, retryFrom ?? hash);
    if (!row) throw new RepositoryError(409, 'Invitation is unavailable for delivery.', 'INVITATION_DELIVERY_CONFLICT');
    if (retryFrom !== undefined) await auditInvitation(tx, actor, 'invitation_retried', id, at, { attempt: row.delivery_attempts });
    return row;
  });

  const activationUrl = fragmentLink(ACTIVATION_PATH, url, { token }).href;
  let deliveryReceipt = null, failure = null;
  try {
    deliveryReceipt = await deliver(mailer, { to: claimed.email, ...invitationEmail({ activationUrl, locale: claimed.locale, privacyUrl: privacyNoticeUrl() }) });
  } catch (error) {
    failure = error;
  }
  // accepted: the transport took responsibility. rejected: nothing was
  // accepted. unknown: acceptance could not be proven and must not be claimed.
  const acceptance = !failure ? 'accepted'
    : failure instanceof MailOutcomeUnknownError ? 'unknown'
      : 'rejected';
  const errorCode = !failure ? null
    : failure instanceof MailNotConfiguredError ? 'MAIL_NOT_CONFIGURED'
      : failure instanceof MailRejectedError ? 'MAIL_REJECTED'
        : failure instanceof MailOutcomeUnknownError ? 'MAIL_OUTCOME_UNKNOWN'
          : 'MAIL_UNAVAILABLE';
  const legacyStatus = acceptance === 'accepted' ? 'sent' : acceptance === 'rejected' ? 'failed' : 'pending';
  return withAuthMutation(db, async tx => {
    const at = new Date().toISOString();
    const row = await tx.get(`UPDATE invitations SET delivery_status = ?, delivered_at = NULL, last_delivery_error = ?,
      acceptance_state = ?, acceptance_phase = ?, acceptance_message_id = ?, acceptance_at = ?
      WHERE id = ? AND token_hash = ? AND delivery_status = 'pending' AND delivery_attempts = ?
      RETURNING ${metadata}, revoked_at`,
    legacyStatus, errorCode, acceptance,
    acceptance === 'rejected' ? 'pre_acceptance' : 'acceptance',
    acceptance === 'accepted' ? deliveryReceipt.messageId : null,
    acceptance === 'accepted' ? at : null,
    id, hash, claimed.delivery_attempts);
    if (!row) throw new Error('Invitation delivery outcome could not be recorded.');
    await auditInvitation(tx, actor,
      acceptance === 'accepted' ? 'invitation_accepted' : acceptance === 'unknown' ? 'invitation_delivery_unknown' : 'invitation_delivery_failed',
      id, at, {
        outcome: acceptance === 'accepted' ? 'success' : acceptance === 'unknown' ? 'unknown' : 'failure',
        attempt: claimed.delivery_attempts, ...(errorCode ? { code: errorCode } : {}),
      });
    if (acceptance === 'accepted') await recordAuthEvent(tx, 'invitation.sent', {
      ...context, userId: actor, at, detail: { invitation_id: id, attempt: claimed.delivery_attempts, ...(actor === null ? { source: 'cli' } : {}) },
    });
    return row;
  });
}

export async function createInvitation(db, email, actor, {
  mailer, publicUrl, locale, cantiere_id, role, demoSandbox = false, context,
}) {
  assertInvitationsOpen();
  const url = deliveryUrl(mailer, publicUrl);
  locale = normalizeLocale(locale);
  const invalidSite = () => new RepositoryError(400, 'Supply a site UUID and a valid role together.', 'INVITATION_SITE_INVALID');
  if ((role !== undefined && !ROLES.includes(role)) ||
      (cantiere_id !== undefined && (typeof cantiere_id !== 'string' || !idPattern.test(cantiere_id)))) {
    throw invalidSite();
  }
  const siteId = cantiere_id?.toLowerCase() ?? null;
  const token = randomBytes(32).toString('base64url');
  const id = await withAuthMutation(db, async tx => {
    const now = new Date();
    const at = now.toISOString();
    // The global auth-mutation boundary was acquired first (withAuthMutation);
    // the actor's user row lock below is defense in depth: `deactivateAccount`
    // acquires this same row lock, so either it commits before this
    // transaction and the post-lock authority recheck below refuses, or it
    // waits here and its revocation pass sees the invitation created by this
    // transaction. This keeps the lock order user → invitation → site, the
    // same order `deactivateAccount` follows.
    await tx.run('UPDATE users SET id = id WHERE id = ?', actor);
    const expired = await tx.get(`UPDATE invitations SET revoked_at = ?
      WHERE email = ? AND ${pending} AND expires_at <= ? RETURNING id`, at, email, at);
    if (!await canManageInvitations(tx, actor)) throw forbidden();
    const site = siteId && await tx.get(`SELECT s.demo_sandbox FROM sites s JOIN accessible_site_members m ON m.site_id = s.id
      WHERE s.id = ? AND m.user_id = ? AND m.role = 'owner'`, siteId, actor);
    if (siteId && !site) {
      if (role === undefined) throw invalidSite();
      throw new RepositoryError(403, 'Site owner authority is required.', 'FORBIDDEN');
    }
    const sandbox = siteId ? Boolean(site.demo_sandbox) : demoSandbox;
    const siteRole = role ?? (sandbox ? DEMO_ROLE : null);
    if ((siteRole === DEMO_ROLE && !sandbox) || (siteId && !siteRole) ||
        (!siteId && siteRole !== null && siteRole !== DEMO_ROLE)) throw invalidSite();
    const id = await insertInvitation(tx, {
      email, created_by: actor, locale, site_id: siteId, site_role: siteRole,
    }, tokenHash(token), now);
    if (expired) await auditInvitation(tx, actor, 'invitation_revoked', expired.id, at);
    await auditInvitation(tx, actor, 'invitation_created', id, at);
    return id;
  });
  return sendInvitation(db, id, token, url, mailer, actor, { context });
}

export async function readInvitation(db, token) {
  if (typeof token !== 'string' || !tokenPattern.test(token)) throw gone();
  const row = await db.get('SELECT email, token_hash, expires_at, used_at, revoked_at, locale FROM invitations WHERE token_hash = ?', tokenHash(token));
  if (!row || row.used_at || row.revoked_at || Date.parse(row.expires_at) <= Date.now()) throw gone(row?.locale);
  return row;
}

export async function activateInvitation(db, invitation, password, confirmation, { ip, userAgent, noticeAcknowledged = false, noticeVersion = null }) {
  if (typeof password !== 'string' || [...password].length < 12 || password.length > 1024 || password !== confirmation) {
    const code = 'INVITATION_PASSWORD_INVALID';
    throw new RepositoryError(400, invitationMessage(invitation.locale, code), code);
  }
  const encoded = await hashPassword(password);
  return withAuthMutation(db, async tx => {
    const at = new Date();
    const timestamp = at.toISOString();
    const row = await tx.get(`UPDATE invitations SET used_at = ?
      WHERE token_hash = ? AND ${pending} AND expires_at > ?
      RETURNING id, email, expires_at, locale, created_by, site_id, site_role`, timestamp, invitation.token_hash, timestamp);
    if (!row || Date.parse(row.expires_at) <= Date.now()) throw gone(invitation.locale);
    // Authority is live at activation, for account-only invitations too: a
    // revoked permission, disabled/restricted/demo issuer or absent issuer
    // aborts the transaction with the same generic gone response as any other
    // unusable token, before any account, membership, notice or session exists.
    if (!await canManageInvitations(tx, row.created_by)) throw gone(row.locale);
    if (row.site_id) {
      // Membership edits also lock this site row. Recheck the original
      // inviter's permission and current active owner scope under the lock;
      // an intended site admission can never silently degrade to an account.
      await tx.run('UPDATE sites SET id = id WHERE id = ?', row.site_id);
      const site = await activeOwnerSite(tx, row.site_id, row.created_by);
      if (!site || (row.site_role === DEMO_ROLE && !site.demo_sandbox)) throw gone(row.locale);
    }
    const user = await tx.get(`INSERT INTO users (id, email, name, password_hash, password_algo, created_at, language, demo_sandbox)
      VALUES (?, ?, ?, ?, 'scrypt', ?, ?, ?) ON CONFLICT DO NOTHING
      RETURNING id, email, name, language, shared_demo, demo_sandbox`, randomUUID(), row.email, row.email, encoded, timestamp, row.locale, row.site_role === DEMO_ROLE);
    if (!user) throw gone(row.locale);
    // The access expiry of the ledger request that issued this invitation is
    // copied onto the new account: login, session creation and session
    // authentication enforce it from here. An invitation with no linked
    // request (issued before the ledger) leaves it NULL, as before.
    const request = await tx.get(`SELECT access_expires_at FROM invitation_requests
      WHERE invitation_id = ? ORDER BY requested_at DESC LIMIT 1`, row.id);
    if (request?.access_expires_at) {
      // PostgreSQL returns a Date for the timestamp column, SQLite a string.
      const accessExpiresAt = request.access_expires_at instanceof Date
        ? request.access_expires_at.toISOString() : request.access_expires_at;
      await tx.run('UPDATE users SET access_expires_at = ? WHERE id = ?', accessExpiresAt, user.id);
    }
    if (row.site_id) {
      const membership = await tx.run('INSERT INTO site_members (site_id, user_id, role) VALUES (?, ?, ?)',
        row.site_id, user.id, row.site_role);
      if (Number(membership?.rowCount || 0) !== 1) throw gone(row.locale);
    }
    await auditInvitation(tx, user.id, 'invitation_used', row.id, timestamp);
    const activity = { userId: user.id, at: timestamp, ip, userAgent, detail: { invitation_id: row.id } };
    await recordAuthEvent(tx, 'invitation.used', activity);
    await recordAuthEvent(tx, 'activation.used', activity);
    // Acknowledgement of the notice is not consent and not acceptance of terms:
    // it records that the text was presented and the person confirmed reading
    // it. The displayed version is carried with the event, so a later change of
    // text can be traced to the version the person actually saw. Nothing is
    // recorded when no published notice exists, because there would be nothing
    // to have read.
    const noticeUrl = privacyNoticeUrl();
    if (noticeAcknowledged && noticeUrl) {
      const version = typeof noticeVersion === 'string' && noticeVersion.trim() ? noticeVersion.trim() : null;
      await recordAuthEvent(tx, 'privacy_notice_acknowledged', {
        userId: user.id, at: timestamp, ip, userAgent,
        detail: { notice_url: noticeUrl, notice_version: version, source: 'activation' },
      });
      // The versioned acknowledgement table mirrors the evidence only when a
      // real version was supplied with the confirmation; a missing version is
      // still recorded in the event but never turned into a fabricated row.
      if (version) {
        await insertNoticeAcknowledgement(tx, {
          userId: user.id, version, method: 'activation', at: timestamp,
        });
      }
    }
    return createSession(tx, user, { ip, userAgent, at, method: 'activation' });
  });
}

function invitationSelector(value) {
  if (typeof value === 'string' && idPattern.test(value)) return ['id', value.toLowerCase()];
  return ['email', normalizeEmail(value)];
}

export async function revokeInvitation(db, value, actor, attemptAccount) {
  if (actor !== null && !idPattern.test(value)) throw notFound();
  const [field, target] = invitationSelector(value);
  const row = await db.get(`SELECT id, email FROM invitations WHERE ${field} = ? AND ${pending}`, target);
  if (!row) throw notFound();
  attemptAccount?.(row.email);
  return withAuthMutation(db, async tx => {
    const at = new Date().toISOString();
    if (actor !== null && !await canManageInvitations(tx, actor)) throw forbidden();
    const revoked = await tx.get(`UPDATE invitations SET revoked_at = ? WHERE id = ? AND ${pending}
      RETURNING id, created_by, site_id`, at, row.id);
    if (!revoked) throw notFound();
    // A site-bound invitation is governed by the same active owner scope used
    // at issue: the global permission alone cannot revoke another site's
    // invitation by id. The trusted CLI (actor === null) stays explicit.
    if (actor !== null && revoked.site_id && !await activeOwnerSite(tx, revoked.site_id, actor)) throw forbidden();
    await auditInvitation(tx, actor, 'invitation_revoked', revoked.id, at);
    return { id: revoked.id, revoked_at: at };
  });
}

export async function listInvitations(db) {
  return db.transaction(async tx => {
    const at = new Date().toISOString();
    await tx.run(`INSERT INTO auth_events (id, event, outcome, detail_json, created_at)
      VALUES (?, 'invitations_listed', 'success', ?, ?)`, randomUUID(), JSON.stringify({ source: 'cli' }), at);
    return tx.all(`SELECT ${metadata}, created_by, site_id, site_role
      FROM invitations WHERE ${pending} AND expires_at > ? ORDER BY created_at, id`, at);
  });
}

export async function retryInvitation(db, value, { mailer, publicUrl }) {
  const url = deliveryUrl(mailer, publicUrl);
  const [field, target] = invitationSelector(value);
  const row = await db.get(`SELECT id, delivery_attempts FROM invitations WHERE ${field} = ? AND ${pending}`, target);
  if (!row) throw notFound();
  return sendInvitation(db, row.id, randomBytes(32).toString('base64url'), url, mailer, null, { retryFrom: row.delivery_attempts });
}

export async function reissueInvitation(db, value, { mailer, publicUrl }) {
  assertInvitationsOpen();
  const url = deliveryUrl(mailer, publicUrl);
  const [field, target] = invitationSelector(value);
  const current = await db.get(`SELECT id, created_by FROM invitations WHERE ${field} = ? AND ${pending}`, target);
  if (!current) throw notFound();
  const token = randomBytes(32).toString('base64url');
  const id = await withAuthMutation(db, async tx => {
    const now = new Date();
    const at = now.toISOString();
    // Same defense-in-depth serialization as createInvitation, behind the
    // global boundary: the original creator's user row is locked in the
    // user → invitation order `deactivateAccount` follows. A concurrent
    // deactivation either commits first — the creator is then disabled and
    // the previous invitation revoked, so the rechecks below refuse — or
    // waits for this transaction and revokes the replacement when it runs.
    // Either way the disabled account never keeps a usable pending invitation.
    const creator = await tx.get('UPDATE users SET id = id WHERE id = ? RETURNING id, disabled_at, restricted_at', current.created_by);
    if (!creator || creator.disabled_at || creator.restricted_at) throw notFound();
    const previous = await tx.get(`UPDATE invitations SET revoked_at = ?
      WHERE id = ? AND ${pending} RETURNING id, email, created_by, locale, site_id, site_role`, at, current.id);
    if (!previous) throw notFound();
    // The replacement inherits the original issuer: that issuer must still
    // hold the active permission and, for a site-bound invitation, active
    // owner authority over the exact site. Any refusal rolls back the
    // previous invitation and never reaches sendInvitation.
    if (!await canManageInvitations(tx, previous.created_by)) throw notFound();
    if (previous.site_id) {
      const site = await activeOwnerSite(tx, previous.site_id, previous.created_by);
      if (!site || (previous.site_role === DEMO_ROLE && !site.demo_sandbox)) throw notFound();
    }
    const id = await insertInvitation(tx, previous, tokenHash(token), now);
    // A ledger request issued against the revoked invitation follows the
    // replacement, so activating it still resolves the request and its
    // access expiry instead of silently losing the link.
    await tx.run('UPDATE invitation_requests SET invitation_id = ? WHERE invitation_id = ?', id, previous.id);
    await auditInvitation(tx, null, 'invitation_revoked', previous.id, at);
    await auditInvitation(tx, null, 'invitation_reissued', id, at, { previous_invitation_id: previous.id });
    return id;
  });
  return sendInvitation(db, id, token, url, mailer, null);
}

// The server never receives a URL fragment. Move the bearer into tab-scoped
// state and strip it from history before any context or activation request.
const activationScript = `const main = document.querySelector('main');
const fields = document.querySelector('#activation-fields');
const alert = document.querySelector('[role="alert"]');
const heading = main.querySelector('h1');
const key = 'sa-invitation-token';
const read = () => { try { return sessionStorage.getItem(key) || ''; } catch { return ''; } };
const save = value => { try { value ? sessionStorage.setItem(key, value) : sessionStorage.removeItem(key); } catch { /* The in-memory value still covers this page. */ } };
const source = new URL(location.href);
const fragment = new URLSearchParams(source.hash.slice(1));
const supplied = fragment.get('token') || source.searchParams.get('token') || '';
const terminal = ['INVITATION_UNAVAILABLE', 'PUBLIC_URL_MISMATCH', 'FORBIDDEN'].includes(main.dataset.code);
let token = terminal ? '' : supplied || read();
save(token);
if (source.hash || source.searchParams.has('token')) history.replaceState(null, '', source.pathname);
let form = document.querySelector('form');
const bind = () => {
  if (!form) return;
  const button = form.querySelector('button');
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const body = new URLSearchParams(new FormData(form));
    body.set('token', token);
    button.disabled = true;
    try {
      const response = await fetch(form.action, { method: 'POST', body, redirect: 'manual' });
      if (response.type === 'opaqueredirect') {
        save('');
        try { sessionStorage.setItem('sa-activated', '1'); } catch { /* Activation already succeeded. */ }
        location.replace('/');
        return;
      }
      const page = new DOMParser().parseFromString(await response.text(), 'text/html');
      alert.textContent = page.querySelector('[role="alert"]')?.textContent || alert.dataset.fallback;
      if (response.status === 410 || response.status === 403) { save(''); form.hidden = true; }
    } catch {
      alert.textContent = alert.dataset.fallback;
    } finally {
      button.disabled = false;
    }
  });
};
bind();
if (main.dataset.fragment === '1') {
  if (!token) {
    fields.replaceChildren();
    alert.textContent = main.dataset.unavailable;
  } else {
    fetch('/api/auth/activate/context', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token }),
    }).then(async response => {
      const context = await response.json().catch(() => null);
      if (!response.ok) {
        alert.textContent = context?.error || alert.dataset.fallback;
        if (response.status === 410 || response.status === 403) save('');
        fields.replaceChildren();
        return;
      }
      if (!context || !['it', 'en'].includes(context.locale) || typeof context.form !== 'string') throw new Error('invalid context');
      document.documentElement.lang = context.locale;
      heading.textContent = context.heading;
      fields.innerHTML = context.form;
      main.dataset.fragment = '0';
      form = fields.querySelector('form');
      bind();
    }).catch(() => { alert.textContent = alert.dataset.fallback; });
  }
}`;
export const activationScriptHash = createHash('sha256').update(activationScript).digest('base64');

export function activationForm({ locale = 'en', noticeVersion = null } = {}) {
  locale = locale === 'it' ? 'it' : 'en';
  const strings = copy[locale];
  const noticeUrl = privacyNoticeUrl();
  // Shown before the password form: the invitee sees where the data goes
  // before entering any of it. Omitted when no valid public page is configured.
  const notice = noticeUrl
    ? `<p><a href="${escapeAttribute(noticeUrl)}" rel="noreferrer">${strings.privacy}</a></p>`
    : '';
  // The answer form carries back the version it displayed, so an
  // acknowledgement cannot be recorded against a text the person never saw.
  const version = typeof noticeVersion === 'string' && noticeVersion.trim() ? noticeVersion.trim() : null;
  const versionField = version
    ? `<input type="hidden" name="notice_version" value="${escapeAttribute(version)}">`
    : '';
  return `${notice}<p>${strings.hint}</p>
    <noscript><p>${strings.javascript}</p></noscript>
    <form method="post" action="/api/auth/activate" novalidate>
      ${versionField}
      <label>${strings.password}<input type="password" name="password" autocomplete="new-password" required minlength="12" maxlength="1024"></label>
      <label>${strings.confirmation}<input type="password" name="confirmation" autocomplete="new-password" required minlength="12" maxlength="1024"></label>
      ${noticeUrl ? `<label class="ack"><input type="checkbox" name="notice_acknowledged" value="1"> ${strings.acknowledge}</label>` : ''}
      <button type="submit">${strings.title}</button>
    </form>`;
}

export function activationContext(locale, noticeVersion) {
  locale = locale === 'it' ? 'it' : 'en';
  return { locale, heading: copy[locale].heading, form: activationForm({ locale, noticeVersion }) };
}

export function activationPage({ locale = 'en', code, showForm = false, noticeVersion = null, fragment = false } = {}) {
  locale = locale === 'it' ? 'it' : 'en';
  const strings = copy[locale];
  const fields = showForm ? activationForm({ locale, noticeVersion })
    : fragment ? '<p role="status">Verifica dell’invito… / Checking invitation…</p>' : '';
  return `<!doctype html>
    <html lang="${locale}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
    <title>SiteAssistant | ${strings.title}</title>
    <style>body{background:#d1e7c0;color:#142c30;font:1rem system-ui;padding:1rem}main{max-width:32rem;margin:auto;background:white;padding:1.25rem;border-radius:.75rem}label{display:block;margin:1rem 0}input,button{box-sizing:border-box;min-height:44px;padding:.5rem;font:inherit}input[type=password]{display:block;width:100%}button{background:#126c57;color:white;border:0;border-radius:.5rem;padding-inline:1rem}</style>
    </head><body><main data-code="${escapeAttribute(code ?? '')}" data-fragment="${fragment ? '1' : '0'}" data-unavailable="${escapeAttribute(fragment ? invitationMessage(locale, 'INVITATION_UNAVAILABLE') : '')}"><p>SiteAssistant</p><h1>${strings.heading}</h1>
    <p role="alert" data-fallback="${strings.INTERNAL_ERROR}">${code ? invitationMessage(locale, code) : ''}</p><div id="activation-fields">${fields}</div></main><script>${activationScript}</script></body></html>`;
}
