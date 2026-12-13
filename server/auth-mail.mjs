import { connect as netConnect } from 'node:net';
import { connect as tlsConnect } from 'node:tls';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';

export class MailNotConfiguredError extends Error {
  constructor() { super('Transactional email is not configured.'); this.code = 'MAIL_NOT_CONFIGURED'; }
}
// Transient: no acceptance was observed before the transport stopped trying.
export class MailDeliveryError extends Error {
  constructor() { super('Transactional email is temporarily unavailable.'); this.code = 'MAIL_UNAVAILABLE'; }
}
// Definitive: the mail service refused the message before accepting it.
export class MailRejectedError extends MailDeliveryError {
  constructor() { super('The mail service rejected the message.'); this.code = 'MAIL_REJECTED'; }
}
// Ambiguous: the message may have been accepted, but acceptance cannot be proven.
export class MailOutcomeUnknownError extends MailDeliveryError {
  constructor() {
    super('The mail service may have accepted the message, but acceptance could not be verified.');
    this.code = 'MAIL_OUTCOME_UNKNOWN';
  }
}

// SMTP/relay acceptance is not final delivery: a later bounce is a separate flow.
export const messageIdPattern = /^<[^<>@\s]{1,900}@[^<>\s]{1,200}>$/;
export const receiptMessageId = value => typeof value === 'string' && messageIdPattern.test(value) ? value : null;
const receipt = value => ({
  messageId: receiptMessageId(value?.messageId),
  transport: typeof value?.transport === 'string' ? value.transport : null,
});

export async function deliver(mailer, message) {
  try { return receipt(await mailer(message)); }
  catch (error) {
    if (error instanceof MailNotConfiguredError || error instanceof MailDeliveryError) throw error;
    throw new MailDeliveryError();
  }
}

const escapeHtml = value => String(value).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
// Read once; templates are pure functions of their arguments and this cached asset.
let logo = '';
try { logo = readFileSync(new URL('../app/assets/logo.svg', import.meta.url)).toString('base64'); } catch { /* Text wordmark below remains available. */ }
function template(subject, content, text, language = 'en') {
  return { subject, text, html: `<!doctype html><html lang="${language}"><body style="margin:0;padding:24px;background:#d1e7c0;color:#142c30;font-family:Arial,sans-serif"><main style="max-width:560px;margin:auto;padding:28px;background:white;border-radius:12px">${logo ? `<img src="data:image/svg+xml;base64,${logo}" width="250" height="66" alt="SiteAssistant">` : '<strong style="color:#126c57;font-size:24px">SiteAssistant</strong>'}<h1 style="font-size:22px;color:#126c57">${escapeHtml(subject)}</h1>${content}<p style="font-size:12px">SiteAssistant</p></main></body></html>` };
}
export function signupNotifyEmail({ email, reviewUrl }) {
  return template('SiteAssistant access request', `<p>Access requested for <strong>${escapeHtml(email)}</strong>.</p><p>This link expires in 72 hours. Review the request before approving or rejecting it:</p><p><a style="color:#126c57" href="${escapeHtml(reviewUrl)}">Review request</a></p>`, `SiteAssistant access request\nEmail: ${email}\nLink expires in 72 hours. Review the request before approving or rejecting it.\nReview request: ${reviewUrl}`);
}
// Never sends a password. The recipient chooses one through a one-time link,
// which is the same mechanism as password recovery and expires after 30 minutes.
export function welcomeEmail({ setPasswordUrl, language }) {
  const link = escapeHtml(setPasswordUrl);
  if (language === 'it') return template('Benvenuto in SiteAssistant',
    `<p>La tua richiesta è stata approvata.</p><p>Scegli la tua password con questo link monouso, che scade dopo 30 minuti.</p><p><a href="${link}">Imposta la password</a></p><p>Nessuno ti chiederà mai la password via email.</p>`,
    `La tua richiesta a SiteAssistant è stata approvata.\nImposta la tua password con questo link monouso, che scade dopo 30 minuti:\n${setPasswordUrl}\nNessuno ti chiederà mai la password via email.`, 'it');
  return template('Welcome to SiteAssistant', `<p>Your request has been approved.</p><p>Choose your password with this one-time link, which expires in 30 minutes:</p><p><a href="${link}">Set your password</a></p><p>Nobody will ever ask for your password by email.</p>`, `Your SiteAssistant request has been approved.\nChoose your password with this one-time link, which expires in 30 minutes:\n${setPasswordUrl}\nNobody will ever ask for your password by email.`);
}
export function resetEmail({ resetUrl, language }) {
  const link = escapeHtml(resetUrl);
  if (language === 'it') return template('Reimposta la password di SiteAssistant',
    `<p>Il link scade tra 30 minuti.</p><p><a href="${link}">Reimposta la password</a></p><p>Se non hai richiesto il reset, puoi ignorare questo messaggio.</p>`,
    `Il link scade tra 30 minuti: ${resetUrl}\nSe non hai richiesto il reset, puoi ignorare questo messaggio.`, 'it');
  return template('SiteAssistant password reset',
    `<p>This link expires in 30 minutes.</p><p><a href="${link}">Reset your password</a></p><p>Ignore this message if you did not request a reset.</p>`,
    `This link expires in 30 minutes: ${resetUrl}\nIgnore this message if you did not request a reset.`);
}

export function invitationEmail({ activationUrl, locale = 'en', privacyUrl = '' }) {
  const it = locale === 'it';
  const subject = it ? 'Il tuo invito a SiteAssistant' : 'Your SiteAssistant invitation';
  const expiry = it ? 'Il link di attivazione scade dopo 72 ore.' : 'The activation link expires after 72 hours.';
  const password = it ? 'Scegli tu la password e nessuno te la chiederà via email.' : 'Choose your password. Nobody will ask for it by email.';
  const action = it ? 'Attiva il tuo account' : 'Activate your account';
  // The notice must reach the invitee before the first data entry. When no
  // valid public page is configured the sentence states what happens without
  // inventing a link.
  const noticeLabel = it ? 'Informativa privacy: come trattiamo i dati' : 'Privacy notice: how we handle your data';
  const notice = privacyUrl
    ? `<p><a href="${escapeHtml(privacyUrl)}">${noticeLabel}</a></p>`
    : `<p>${it ? 'Informativa privacy: chiedila all’amministratore prima di attivare l’account.' : 'Privacy notice: ask the administrator for it before activating the account.'}</p>`;
  return template(subject,
    `<p>${expiry}</p><p><a href="${escapeHtml(activationUrl)}">${action}</a></p><p>${password}</p>${notice}`,
    `${subject}\n${expiry}\n${activationUrl}\n${password}\n${privacyUrl ? `${noticeLabel}: ${privacyUrl}` : noticeLabel}`,
    it ? 'it' : 'en');
}

const mailbox = value => typeof value === 'string' && value.length <= 254 && /^[^\s@<>\x00-\x1f\x7f]+@[^\s@<>\x00-\x1f\x7f]+\.[^\s@<>\x00-\x1f\x7f]+$/.test(value);
function configuration(env) {
  const port = Number(env.SMTP_PORT || 587), from = env.SMTP_FROM || env.EMAIL;
  if (!env.SMTP_HOST || ![465, 587].includes(port) || !mailbox(env.EMAIL) || !mailbox(from) || !env.EMAIL_PASSWORD) throw new MailNotConfiguredError();
  return { host: env.SMTP_HOST, port, from, email: env.EMAIL, password: env.EMAIL_PASSWORD };
}

// A single command is in flight. Buffer complete multiline replies, including
// greetings that arrive before the caller starts waiting for them.
function replies(socket) {
  let buffer = '', lines = [], queue = [], waiting, failure;
  const fail = () => { failure = new MailDeliveryError(); if (waiting) { waiting.reject(failure); waiting = null; } };
  const data = chunk => {
    buffer += chunk.toString('utf8');
    if (buffer.length > 65536 || lines.length > 100) { fail(); socket.destroy(); return; }
    let end;
    while ((end = buffer.indexOf('\r\n')) >= 0) {
      const line = buffer.slice(0, end); buffer = buffer.slice(end + 2);
      if (!/^\d{3}[ -]/.test(line) || (lines.length && line.slice(0, 3) !== lines[0].slice(0, 3))) { fail(); socket.destroy(); return; }
      lines.push(line);
      if (line[3] === ' ') {
        const reply = { code: Number(line.slice(0, 3)), lines }; lines = [];
        if (waiting) { waiting.resolve(reply); waiting = null; } else queue.push(reply);
      }
    }
  };
  socket.on('data', data); socket.on('error', fail); socket.on('close', fail); socket.on('end', fail);
  return {
    next: () => queue.length ? Promise.resolve(queue.shift()) : failure ? Promise.reject(failure) : new Promise((resolve, reject) => { waiting = { resolve, reject }; }),
    detach() { socket.off('data', data); socket.off('error', fail); socket.off('close', fail); socket.off('end', fail); },
  };
}
function opened(socket, event) {
  return new Promise((resolve, reject) => {
    const cleanup = () => { socket.off(event, ready); socket.off('error', fail); socket.off('close', fail); };
    const ready = () => { cleanup(); resolve(); };
    const fail = () => { cleanup(); reject(new MailDeliveryError()); };
    socket.once(event, ready); socket.once('error', fail); socket.once('close', fail);
  });
}
const base64Lines = text => Buffer.from(text, 'utf8').toString('base64').match(/.{1,76}/g)?.join('\r\n') || '';
function mime({ to, subject, text, html }, from) {
  if (!mailbox(to) || typeof subject !== 'string' || /[\r\n]/.test(subject) || typeof text !== 'string' || !text || typeof html !== 'string' || !html) throw new MailDeliveryError();
  const boundary = `sa-${randomUUID()}`;
  const messageId = `<${randomUUID()}@${from.split('@')[1]}>`;
  const body = [`From: ${from}`, `To: ${to}`, `Subject: =?UTF-8?B?${Buffer.from(subject).toString('base64')}?=`, `Date: ${new Date().toUTCString()}`, `Message-ID: ${messageId}`, 'MIME-Version: 1.0', `Content-Type: multipart/alternative; boundary="${boundary}"`, '',
    ...['plain', 'html'].flatMap(type => [`--${boundary}`, `Content-Type: text/${type}; charset=utf-8`, 'Content-Transfer-Encoding: base64', '', base64Lines(type === 'plain' ? text : html)]), `--${boundary}--`, ''].join('\r\n');
  return { body, messageId };
}

export function createSmtpMailer({ env = process.env, connect = netConnect, connectTls = tlsConnect, timeoutMs = 15000 } = {}) {
  const send = async message => {
    const config = configuration(env);
    const { body, messageId } = mime(message, config.from);
    let socket, reader, timer, awaitingAcceptance = false;
    try {
      socket = config.port === 465 ? connectTls({ host: config.host, port: config.port, servername: config.host, rejectUnauthorized: true }) : connect({ host: config.host, port: config.port });
      // An absolute deadline bounds connection, TLS negotiation and SMTP replies.
      timer = setTimeout(() => socket.destroy(new MailDeliveryError()), timeoutMs);
      reader = replies(socket);
      await opened(socket, config.port === 465 ? 'secureConnect' : 'connect');
      // 4xx replies are transient, 5xx replies are a definitive refusal.
      const refuse = reply => reply.code >= 500 ? new MailRejectedError() : new MailDeliveryError();
      const expect = async codes => { const reply = await reader.next(); if (!codes.includes(reply.code)) throw refuse(reply); return reply; };
      const command = async (line, codes) => { socket.write(`${line}\r\n`); return await expect(codes); };
      await expect([220]);
      let capabilities = await command('EHLO siteassistant', [250]);
      if (config.port === 587) {
        if (!capabilities.lines.some(line => /^250[ -]STARTTLS\b/i.test(line))) throw new MailDeliveryError();
        await command('STARTTLS', [220]);
        reader.detach();
        socket = connectTls({ socket, servername: config.host, rejectUnauthorized: true });
        reader = replies(socket);
        await opened(socket, 'secureConnect');
        capabilities = await command('EHLO siteassistant', [250]);
      }
      const auth = capabilities.lines.find(line => /^250[ -]AUTH[ =]/i.test(line)) || '';
      if (/\bPLAIN\b/i.test(auth)) {
        const credentials = Buffer.from(`\0${config.email}\0${config.password}`).toString('base64');
        const result = await command(`AUTH PLAIN ${credentials}`, [235, 334]);
        if (result.code === 334) await command(credentials, [235]);
      } else if (/\bLOGIN\b/i.test(auth)) {
        await command('AUTH LOGIN', [334]);
        await command(Buffer.from(config.email).toString('base64'), [334]);
        await command(Buffer.from(config.password).toString('base64'), [235]);
      } else throw new MailDeliveryError();
      await command(`MAIL FROM:<${config.from}>`, [250]);
      await command(`RCPT TO:<${message.to}>`, [250, 251]);
      await command('DATA', [354]);
      // MIME parts use base64; dot-stuff the envelope too for completeness.
      socket.write(`${body.replace(/^\./gm, '..')}\r\n.\r\n`);
      // A failure while the final reply is outstanding is ambiguous: the
      // server may already have accepted the message. Never retry it as failed.
      awaitingAcceptance = true;
      const acknowledgement = await reader.next();
      awaitingAcceptance = false;
      if (acknowledgement.code !== 250) throw refuse(acknowledgement);
      // Once DATA is acknowledged, QUIT failure must not undo accepted mail.
      try { await command('QUIT', [221]); } catch { /* Delivery was acknowledged. */ }
      socket.end();
      return { messageId, transport: 'smtp' };
    } catch (error) {
      if (awaitingAcceptance) throw new MailOutcomeUnknownError();
      if (error instanceof MailNotConfiguredError || error instanceof MailDeliveryError) throw error;
      throw new MailDeliveryError();
    } finally {
      clearTimeout(timer);
      if (socket) socket.destroy();
    }
  };
  send.assertConfigured = () => { configuration(env); };
  return send;
}
const receiptBodyLimit = 8192;
// Errors raised before the request can leave the process: DNS, connection and
// TLS setup. Anything else may have reached the relay and been accepted.
const preTransmissionCodes = new Set([
  'ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'EHOSTUNREACH', 'ENETUNREACH', 'EADDRNOTAVAIL',
  'CERT_HAS_EXPIRED', 'DEPTH_ZERO_SELF_SIGNED_CERT', 'ERR_TLS_CERT_ALTNAME_INVALID',
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'ERR_INVALID_URL', 'UND_ERR_CONNECT_TIMEOUT',
]);
const transportCode = error => error?.cause?.code ?? error?.code ?? null;
// Read at most a small JSON receipt. A body that is absent, malformed,
// oversized or unreadable never changes the acceptance documented by a 202.
async function receiptBody(response, signal) {
  if (!response.body) return null;
  const json = /^application\/json\b/i.test(response.headers?.get?.('content-type') ?? '');
  const reader = response.body.getReader();
  let abort;
  const aborted = new Promise((_, reject) => {
    abort = () => { reader.cancel().catch(() => {}); reject(new Error('aborted')); };
    if (signal.aborted) abort();
    else signal.addEventListener('abort', abort, { once: true });
  });
  aborted.catch(() => {});
  try {
    const chunks = [];
    let size = 0;
    for (;;) {
      const { value, done } = await Promise.race([reader.read(), aborted]);
      if (done) break;
      size += value.byteLength;
      if (size > receiptBodyLimit) { reader.cancel().catch(() => {}); return null; }
      chunks.push(value);
    }
    if (!json) return null;
    let value;
    try { value = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { return null; }
    return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
  } finally {
    signal.removeEventListener('abort', abort);
  }
}

export function createHttpMailer({ env = process.env, fetchImpl = fetch, timeoutMs = 20000 } = {}) {
  const configured = () => {
    const { MAIL_API_URL: url, MAIL_API_TOKEN: token } = env;
    if (!url || !token || URL.parse(url)?.protocol !== 'https:') throw new MailNotConfiguredError();
    return { url, token };
  };
  const send = async message => {
    const { url, token } = configured();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetchImpl(url, {
        method: 'POST',
        redirect: 'error',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ to: message.to, subject: message.subject, text: message.text, html: message.html }),
        signal: controller.signal,
      });
      if (response.status === 202) {
        // The relay documents acceptance with 202. The body only identifies the
        // accepted message, so a body failure must not turn acceptance into a
        // failure: the Message-ID is then recorded as absent, never invented.
        let body = null;
        try { body = await receiptBody(response, controller.signal); } catch { body = null; }
        if (body && typeof body.status === 'string' && body.status !== 'accepted') throw new MailOutcomeUnknownError();
        return { messageId: receiptMessageId(body?.message_id), transport: 'relay' };
      }
      // Drain a bounded error body without using its text for classification.
      await receiptBody(response, controller.signal).catch(() => null);
      // Temporary unavailability: nothing was accepted, a later attempt is safe.
      if ([408, 425, 429, 503].includes(response.status)) throw new MailDeliveryError();
      // Definitive refusal before acceptance.
      if (response.status >= 400 && response.status < 500) throw new MailRejectedError();
      // 502 and other server errors do not prove that nothing was accepted.
      throw new MailOutcomeUnknownError();
    } catch (error) {
      if (error instanceof MailNotConfiguredError || error instanceof MailDeliveryError) throw error;
      // A rejection after the request was written may hide an accepted message:
      // only a failure that provably happened before transmission is retryable.
      if (preTransmissionCodes.has(transportCode(error))) throw new MailDeliveryError();
      throw new MailOutcomeUnknownError();
    } finally {
      clearTimeout(timer);
    }
  };
  send.assertConfigured = () => { configured(); };
  return send;
}
export const sendMail = process.env.MAIL_API_URL || process.env.MAIL_API_TOKEN ? createHttpMailer() : createSmtpMailer();
