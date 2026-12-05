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
// There is an HTTP route for this module in server/http.mjs; the interface that
// would call it is a later slice.

import { appendAuditEvent } from './audit.mjs';
import {
  deliver, MailNotConfiguredError, MailOutcomeUnknownError, MailRejectedError,
} from './auth-mail.mjs';
import { getClientMessage } from './client-messages.mjs';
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
const alreadySent = () => new RepositoryError(409,
  'The message has already been accepted by the transport.', 'CLIENT_MESSAGE_ALREADY_SENT');
// The claim found the message unsent but could not take it: another sender is
// holding it, or a previous attempt left it rejected or unknown. This slice has
// no retry, so the caller is told to look, not to send again.
const conflict = () => new RepositoryError(409,
  'The message is already being delivered or its delivery is closed.', 'CLIENT_MESSAGE_DELIVERY_CONFLICT');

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
  return { ...message, recipients };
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
export async function sendClientMessage(db, messageId, { mailer, version } = {}, user) {
  if (!user?.id) throw new RepositoryError(401, 'Authentication required.', 'UNAUTHENTICATED');
  // A missing transport is a configuration defect, not a send attempt: refuse
  // before the claim so the one delivery the message has is not consumed.
  if (typeof mailer !== 'function') throw new MailNotConfiguredError();

  const message = await getClientMessage(db, messageId, user);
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
  const claimed = await db.run(`UPDATE client_messages
    SET delivery_state = 'sending', sent_at = ?, sent_by = ?
    WHERE id = ? AND site_id = ? AND state = 'approved' AND delivery_state = 'unsent'`,
  at, user.id, message.id, message.site_id);
  if (Number(claimed?.rowCount ?? 1) === 0) throw conflict();

  const results = [];
  for (const recipient of message.recipients) results.push(await deliverTo(mailer, message, recipient));
  const deliveryState = summaryState(results);

  // The outcome write is a second transaction: the network call above is not
  // inside it, and every update names the recipient id it belongs to.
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
    const recorded = await tx.run(`UPDATE client_messages SET delivery_state = ?
      WHERE id = ? AND site_id = ? AND delivery_state = 'sending'`,
    deliveryState, message.id, message.site_id);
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
