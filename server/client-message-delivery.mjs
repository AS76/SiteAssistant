// Client message delivery: an approved message is handed to the mail transport
// exactly once, and the outcome is recorded per recipient. A message that never
// reached approval is refused before anything leaves the process, and an
// acceptance is recorded only when the transport observed it.
//
// The claim is one conditional UPDATE on the message: unsent -> sending. It is
// committed before the network call, so a second sender finds the row already
// taken instead of writing a second time; the database transaction that records
// the outcome is a separate act, because a transaction must never wait on a
// network call. The recipient rows make the outcome write repeatable: each
// update names the recipient id, so a repeated write lands on the same row.
//
// The transport accepts one mailbox per message (`to` is a single address, not
// a header list). The module therefore sends one message per recipient and
// records the outcome per recipient. That also keeps a bcc address out of every
// visible header: it is only ever the envelope of its own delivery.
//
// There is an HTTP route for this module in server/http.mjs. A send happens
// once; a *rejected* delivery may be retried explicitly, recipient by recipient,
// by a person. An unknown outcome is never retried automatically: a resend could
// duplicate a delivery that already happened, so it needs a human decision.
//
// Lock order: every transaction that writes both tables updates
// client_message_recipients before client_messages. Recovery and both outcome
// writes follow it so concurrent transactions on PostgreSQL cannot deadlock.

import { appendAuditEvent } from './audit.mjs';
import {
  deliver, MailNotConfiguredError, MailOutcomeUnknownError, MailRejectedError,
} from './auth-mail.mjs';
import {
  getClientMessage, isStuckSending, stuckSendingCutoff,
} from './client-messages.mjs';
import { RepositoryError, requireRole } from './repository.mjs';

const SEND_ROLES = ['owner', 'editor'];
// The recipient table columns a caller needs to see what happened per address.
const recipientMetadata = `id, message_id, email, name, kind, ordinal, delivery_state,
  delivery_attempts, last_delivery_error, acceptance_message_id, delivered_at`;

// The audit snapshot is the persisted message without its recipients: the
// delivery moved the message, and listing every address again would bury that.
const auditSnapshot = ({ recipients, ...row }) => row;

const notApproved = state => new RepositoryError(409,
  `The message cannot be sent while it is ${state}.`, 'CLIENT_MESSAGE_NOT_APPROVED');
// The route names a site in the path. A message that belongs to another site is
// not found through this URL, exactly as the listing routes answer, so a send or
// a retry can never act on a site the request did not name.
const foreignMessage = () => new RepositoryError(404, 'Unknown client message.', 'MESSAGE_NOT_FOUND');
const alreadySent = () => new RepositoryError(409,
  'The message has already been accepted by the transport.', 'CLIENT_MESSAGE_ALREADY_SENT');
// The claim found the message in a state it cannot take: another sender is
// holding it, or the delivery has not been attempted yet. A rejected delivery
// is retried by retryClientMessage, not by a second send.
const conflict = () => new RepositoryError(409,
  'The message is already being delivered or its delivery is closed.', 'CLIENT_MESSAGE_DELIVERY_CONFLICT');
// An unknown outcome cannot be retried by the system: the transport may already
// have delivered the message, so a resend could duplicate it. A person decides.
const unknownDelivery = () => new RepositoryError(409,
  'The delivery outcome is unknown; retrying could duplicate it.', 'CLIENT_MESSAGE_DELIVERY_UNKNOWN');
// Only a delivery still in sending beyond the threshold can be closed. An
// outcome that landed in the meantime is not overwritten, and an unknown
// outcome is out of scope.
const notStuck = () => new RepositoryError(409,
  'Only a delivery stuck in sending beyond the threshold can be closed.',
  'CLIENT_MESSAGE_DELIVERY_NOT_STUCK');

// The transport requires an HTML alternative as well as the plain text. The
// body is prose, not markup: newlines become line breaks and everything else is
// escaped with the same rule the auth mail templates use. The rule is repeated
// here because auth-mail.mjs keeps it private and this slice must not change it.
const escapeHtml = value => String(value).replace(/[&<>"']/g,
  c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const htmlBody = text => `<p>${escapeHtml(text).replace(/\r?\n/g, '<br>')}</p>`;

// The stable code of a failure, never the transport's own message: that can
// carry a host or an address the record should not keep.
const failureCode = error => error instanceof MailNotConfiguredError ? 'MAIL_NOT_CONFIGURED'
  : error instanceof MailRejectedError ? 'MAIL_REJECTED'
    : error instanceof MailOutcomeUnknownError ? 'MAIL_OUTCOME_UNKNOWN'
      : 'MAIL_UNAVAILABLE';

// accepted: the transport took responsibility. rejected: nothing was accepted.
// unknown: acceptance could not be proven and must not be claimed.
async function deliverTo(mailer, message, recipient) {
  try {
    const receipt = await deliver(mailer, {
      to: recipient.email,
      subject: message.subject,
      text: message.body,
      html: htmlBody(message.body),
    });
    return { state: 'accepted', messageId: receipt.messageId, error: null };
  } catch (error) {
    return {
      state: error instanceof MailOutcomeUnknownError ? 'unknown' : 'rejected',
      messageId: null,
      error: failureCode(error),
    };
  }
}

// The message is accepted only if every recipient was accepted; an unproven
// outcome makes the whole summary unknown; anything else is not accepted, and a
// mixed result (some addresses accepted, some refused) is summarised as
// rejected while the recipient rows keep which ones were accepted.
function summaryState(results) {
  if (results.every(result => result.state === 'accepted')) return 'accepted';
  if (results.some(result => result.state === 'unknown')) return 'unknown';
  return 'rejected';
}

async function deliveriesOf(db, message) {
  const recipients = await db.all(`SELECT ${recipientMetadata}
    FROM client_message_recipients WHERE message_id = ? ORDER BY ordinal, id`, message.id);
  return { ...message, recipients, stuck_sending: isStuckSending(message) };
}

// Send an approved client message once. The order is deliberate: the site gate
// first (a message of another site is a 404, not a hint that it exists), then
// the approval gate, then the already-sent gate, then the claim. No path may
// send a message that is not approved.
//
// `version` is optional and exists for the HTTP contract: a caller may pin the
// revision it reviewed, so an approval screen left open across a
// reject-and-rework cycle is refused instead of sending a revision the caller
// never saw. It is not a new requirement on the callers that do not pass it.
export async function sendClientMessage(db, messageId, { mailer, version, siteId } = {}, user) {
  if (!user?.id) throw new RepositoryError(401, 'Authentication required.', 'UNAUTHENTICATED');
  // A missing transport is a configuration defect, not a send attempt: refuse
  // before the claim so the one delivery the message has is not consumed.
  if (typeof mailer !== 'function') throw new MailNotConfiguredError();

  const message = await getClientMessage(db, messageId, user);
  if (siteId !== undefined && message.site_id !== siteId) throw foreignMessage();
  await requireRole(db, message.site_id, user, SEND_ROLES);
  if (message.state !== 'approved') throw notApproved(message.state);
  if (message.delivery_state === 'accepted') throw alreadySent();
  if (version !== undefined && Number(version) !== Number(message.version)) {
    throw new RepositoryError(409,
      'The message changed while you were reviewing it.', 'MESSAGE_CONFLICT');
  }
  // An approved message always has recipients, because creation requires them.
  // The guard exists so a broken row can never be summarised as an empty send.
  if (!message.recipients.length) throw conflict();
  mailer.assertConfigured?.();

  // Commit the claim before delivering: the transaction is closed here, and the
  // conditional WHERE is what makes exactly one sender win.
  const at = new Date().toISOString();
  // `updated_at` marks the instant the row entered sending, which is what the
  // explicit recovery uses to tell a stuck claim from one still in progress.
  const claimed = await db.run(`UPDATE client_messages
    SET delivery_state = 'sending', sent_at = ?, sent_by = ?, updated_at = ?
    WHERE id = ? AND site_id = ? AND state = 'approved' AND delivery_state = 'unsent'`,
  at, user.id, at, message.id, message.site_id);
  if (Number(claimed?.rowCount ?? 1) === 0) throw conflict();

  const results = [];
  for (const recipient of message.recipients) results.push(await deliverTo(mailer, message, recipient));
  const deliveryState = summaryState(results);

  // The outcome write is a second transaction: the network call above is not
  // inside it, and every update names the recipient id it belongs to.
  // Recipients before the message row: the module's canonical lock order.
  return db.transaction(async tx => {
    const now = new Date().toISOString();
    for (const [index, recipient] of message.recipients.entries()) {
      const result = results[index];
      await tx.run(`UPDATE client_message_recipients
        SET delivery_state = ?, delivery_attempts = delivery_attempts + 1,
          last_delivery_error = ?, acceptance_message_id = ?, delivered_at = ?
        WHERE id = ? AND message_id = ?`,
      result.state, result.error, result.messageId,
      result.state === 'accepted' ? now : null, recipient.id, message.id);
    }
    const recorded = await tx.run(`UPDATE client_messages SET delivery_state = ?, updated_at = ?
      WHERE id = ? AND site_id = ? AND delivery_state = 'sending'`,
    deliveryState, now, message.id, message.site_id);
    if (Number(recorded?.rowCount ?? 1) === 0) {
      throw new Error('Client message delivery outcome could not be recorded.');
    }
    const after = await tx.get('SELECT * FROM client_messages WHERE id = ?', message.id);
    // One advisory event per send: the recipient table is the detailed record,
    // so this note states the summary and how many addresses it covers.
    await appendAuditEvent(tx, {
      entityType: 'client_message', action: 'update',
      before: auditSnapshot(message), after: auditSnapshot(after), actor: user.id, at: now,
      note: `Delivery ${deliveryState} for ${message.recipients.length} `
        + `recipient${message.recipients.length === 1 ? '' : 's'}.`,
    });
    return deliveriesOf(tx, after);
  });
}

// What happened per address, plus the message-level summary. Every site role
// that may read the message may read what happened to it.
export async function listClientMessageDeliveries(db, messageId, user) {
  const message = await getClientMessage(db, messageId, user);
  return deliveriesOf(db, message);
}

// Retry a rejected delivery, only for the recipients whose last outcome was
// rejected. Accepted recipients are left untouched: their attempt count and
// receipt are the evidence that they already received the message. The claim
// moves the message rejected -> sending under the same conditional-update rule
// as the first send, so of two retries exactly one wins and nothing is sent
// twice.
//
// The review revision is not touched: the approved content did not change, so
// `version` is accepted only to refuse a screen that no longer matches the
// message, and it is not incremented here. The original `sent_at` and `sent_by`
// remain the record of the first handoff; every recipient row counts its own
// attempts and the audit event names who retried.
export async function retryClientMessage(db, messageId, { mailer, version, siteId } = {}, user) {
  if (!user?.id) throw new RepositoryError(401, 'Authentication required.', 'UNAUTHENTICATED');
  // A missing transport is a configuration defect, not a retry: refuse before
  // the claim so the message is not left holding a claim it cannot fulfil.
  if (typeof mailer !== 'function') throw new MailNotConfiguredError();

  const message = await getClientMessage(db, messageId, user);
  if (siteId !== undefined && message.site_id !== siteId) throw foreignMessage();
  await requireRole(db, message.site_id, user, SEND_ROLES);
  if (message.state !== 'approved') throw notApproved(message.state);
  if (message.delivery_state === 'accepted') throw alreadySent();
  // An unknown outcome may already have been delivered: a resend could duplicate
  // it, so a person decides, not the system.
  if (message.delivery_state === 'unknown') throw unknownDelivery();
  // Only rejected is retryable. unsent was never attempted and sending is held
  // by another caller; both are conflicts, not retries.
  if (message.delivery_state !== 'rejected') throw conflict();
  if (version !== undefined && Number(version) !== Number(message.version)) {
    throw new RepositoryError(409,
      'The message changed while you were reviewing it.', 'MESSAGE_CONFLICT');
  }

  // The transport is checked before the claim: a configuration defect must leave
  // the message retryable, not hold it in sending with nothing sent.
  mailer.assertConfigured?.();

  // The claim and the recipient snapshot are one act. A read before the claim
  // could be stale: another retry may accept one address while leaving another
  // rejected, and the claim would then succeed against a set that already went
  // out. Claim first, then read inside the same transaction; if nothing is left
  // to retry, throwing rolls the claim back so the message stays rejected.
  const claimedAt = new Date().toISOString();
  const { retryable, recipients } = await db.transaction(async tx => {
    const claimed = await tx.run(`UPDATE client_messages
      SET delivery_state = 'sending', updated_at = ?
      WHERE id = ? AND site_id = ? AND state = 'approved' AND delivery_state = 'rejected'`,
    claimedAt, message.id, message.site_id);
    if (Number(claimed?.rowCount ?? 1) === 0) throw conflict();
    const rows = await tx.all(`SELECT ${recipientMetadata}
      FROM client_message_recipients WHERE message_id = ? ORDER BY ordinal, id`, message.id);
    const pending = rows.filter(row => row.delivery_state === 'rejected');
    // Every address was accepted by the retry that won the race: nothing to send.
    if (!pending.length) throw conflict();
    return { retryable: pending, recipients: rows };
  });

  const outcomes = new Map();
  for (const recipient of retryable) {
    outcomes.set(recipient.id, await deliverTo(mailer, message, recipient));
  }
  // The summary is recomputed over the complete recipient set, using the stored
  // outcome for the addresses that were not retried, with the same semantics as
  // the first send: accepted only if every address is accepted.
  const results = recipients.map(recipient => outcomes.get(recipient.id) ?? {
    state: recipient.delivery_state,
    messageId: recipient.acceptance_message_id,
    error: recipient.last_delivery_error,
  });
  const deliveryState = summaryState(results);

  // Recipients before the message row: the module's canonical lock order.
  return db.transaction(async tx => {
    const now = new Date().toISOString();
    for (const recipient of retryable) {
      const result = outcomes.get(recipient.id);
      await tx.run(`UPDATE client_message_recipients
        SET delivery_state = ?, delivery_attempts = delivery_attempts + 1,
          last_delivery_error = ?, acceptance_message_id = ?, delivered_at = ?
        WHERE id = ? AND message_id = ?`,
      result.state, result.error, result.messageId,
      result.state === 'accepted' ? now : null, recipient.id, message.id);
    }
    const recorded = await tx.run(`UPDATE client_messages SET delivery_state = ?, updated_at = ?
      WHERE id = ? AND site_id = ? AND delivery_state = 'sending'`,
    deliveryState, now, message.id, message.site_id);
    if (Number(recorded?.rowCount ?? 1) === 0) {
      throw new Error('Client message retry outcome could not be recorded.');
    }
    const after = await tx.get('SELECT * FROM client_messages WHERE id = ?', message.id);
    // One advisory event per retry, naming the coverage. The recipient table
    // stays the per-address record; this note is what separates a retry from the
    // first send in the trail.
    await appendAuditEvent(tx, {
      entityType: 'client_message', action: 'update',
      before: auditSnapshot(message), after: auditSnapshot(after), actor: user.id, at: now,
      note: `Delivery retry ${deliveryState} for ${retryable.length} of `
        + `${recipients.length} recipient${recipients.length === 1 ? '' : 's'}.`,
    });
    return deliveriesOf(tx, after);
  });
}

// Close a delivery left in sending beyond the threshold. This is an explicit
// site-owner action: no timer, no background sweep and no resend. The outcome
// is unknown, not accepted and not retryable, because the interrupted process
// may already have reached the transport. The conditional UPDATE repeats the
// sending state and the age of the claim, so an outcome recorded concurrently
// wins and this close refuses; accepted recipient receipts are never altered.
export async function closeStuckClientMessage(db, messageId, { siteId } = {}, user) {
  if (!user?.id) throw new RepositoryError(401, 'Authentication required.', 'UNAUTHENTICATED');
  const message = await getClientMessage(db, messageId, user);
  if (siteId !== undefined && message.site_id !== siteId) throw foreignMessage();
  await requireRole(db, message.site_id, user, ['owner']);
  if (!isStuckSending(message)) throw notStuck();

  const now = new Date().toISOString();
  const cutoff = stuckSendingCutoff(Date.parse(now));
  return db.transaction(async tx => {
    // Same lock order as the delivery outcome transactions: recipients first,
    // then the message row. If the conditional message update refuses because
    // an outcome landed concurrently, throwing rolls this recipient write back.
    // Rows already accepted keep their receipt, delivered_at and attempt count.
    // Every other row becomes unverifiable: the interrupted attempt may have
    // happened for that address, and it must not look safely unsent or rejected.
    await tx.run(`UPDATE client_message_recipients SET delivery_state = 'unknown'
      WHERE message_id = ? AND delivery_state <> 'accepted'`, message.id);
    const closed = await tx.run(`UPDATE client_messages
      SET delivery_state = 'unknown', updated_at = ?
      WHERE id = ? AND site_id = ? AND state = 'approved'
        AND delivery_state = 'sending' AND updated_at <= ?`,
    now, message.id, message.site_id, cutoff);
    if (Number(closed?.rowCount ?? 1) === 0) throw notStuck();
    const after = await tx.get('SELECT * FROM client_messages WHERE id = ?', message.id);
    await appendAuditEvent(tx, {
      entityType: 'client_message', action: 'update',
      before: auditSnapshot(message), after: auditSnapshot(after), actor: user.id, at: now,
      note: `Stuck delivery closed as unknown for ${message.recipients.length} `
        + `recipient${message.recipients.length === 1 ? '' : 's'}.`,
    });
    return deliveriesOf(tx, after);
  });
}
