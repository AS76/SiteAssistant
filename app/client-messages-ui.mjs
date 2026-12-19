// Pure rules for the client-message screen: no DOM and no i18n here.
// The server owns the lifecycle (server/client-messages.mjs and
// server/client-message-delivery.mjs); these helpers mirror it so that a button
// and the API cannot disagree, and the view maps the returned keys to copy.
export const MAX_RECIPIENTS = 50;
export const REJECT_NOTE_MIN = 3;

const WRITE_ROLES = ['owner', 'editor'];
const SEND_ROLES = ['owner', 'editor'];
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MAX_EMAIL = 254;

const deliveryState = message => message?.delivery_state ?? message?.deliveryState ?? 'unsent';
const canWrite = role => WRITE_ROLES.includes(role);

// The send rule copies the server: an approved message that has not left yet,
// sent by a role the transport gate accepts. An approved message that was
// accepted, rejected or is still sending has no second attempt in this slice.
export function canSend(message, role) {
  return SEND_ROLES.includes(role) && message?.state === 'approved'
    && deliveryState(message) === 'unsent';
}

// The retry rule copies the server: only an approved message whose delivery was
// rejected may be sent again, and only by a role that may send. An accepted
// message has no retry, and an unknown outcome is not a retry at all: a person
// has to decide, because the first attempt may already have been delivered.
export function canRetry(message, role) {
  return SEND_ROLES.includes(role) && message?.state === 'approved'
    && deliveryState(message) === 'rejected';
}

// The recovery rule copies the server: only the site owner may close a
// delivery that the server reports as stuck in sending beyond the threshold.
// The server computes `stuck_sending` from the claim instant, so the browser
// clock never decides eligibility.
export function canCloseStuck(message, role) {
  return role === 'owner' && message?.state === 'approved'
    && deliveryState(message) === 'sending' && message?.stuck_sending === true;
}

// What this role may do with a message in this state, in display order. The
// list is the server's state machine plus its owner/editor split: an editor
// submits but never approves, and a cancelled message may be withdrawn by the
// site owner only. A viewer gets no actions at all.
export function messageActions(message, role) {
  if (!canWrite(role)) return [];
  const state = message?.state;
  const actions = [];
  const add = (id, labelKey) => actions.push({ id, labelKey });
  if (state === 'draft') {
    add('submit', 'clientActionSubmit');
    add('edit', 'clientActionEdit');
    add('cancel', 'clientActionCancel');
    add('delete', 'clientActionDelete');
  } else if (state === 'in_review') {
    if (role === 'owner') {
      add('approve', 'clientActionApprove');
      add('reject', 'clientActionReject');
    }
    add('cancel', 'clientActionCancel');
  } else if (state === 'rejected') {
    add('rework', 'clientActionRework');
    add('edit', 'clientActionEdit');
    add('cancel', 'clientActionCancel');
    add('delete', 'clientActionDelete');
  } else if (state === 'approved') {
    if (canSend(message, role)) add('send', 'clientActionSend');
    else if (canRetry(message, role)) add('retry', 'clientActionRetry');
    else if (canCloseStuck(message, role)) add('closeStuck', 'clientActionCloseStuck');
  } else if (state === 'cancelled' && role === 'owner') {
    add('delete', 'clientActionDelete');
  }
  return actions;
}

// One address per line or comma. The address is kept as typed, duplicates are
// dropped by lowercase comparison, and the limit is the server's 50. Errors are
// field-level entries the view prints under the recipients field; a caller that
// sees any error must not submit, so `recipients` is returned unfiltered for
// the message to be complete rather than silently short.
export function parseRecipients(text, existing = []) {
  // An address that already belongs to this message keeps its name and its kind.
  // Rebuilding every row as `to` would quietly turn a Cc into a direct recipient
  // and drop a name the author had entered, just because the subject was edited.
  const known = new Map();
  for (const row of Array.isArray(existing) ? existing : []) {
    const key = String(row?.email ?? '').trim().toLowerCase();
    if (!key || !EMAIL.test(key)) continue;
    const kind = row?.kind === 'cc' || row?.kind === 'bcc' ? row.kind : 'to';
    const name = typeof row?.name === 'string' && row.name.trim() ? row.name : undefined;
    known.set(`${key}\u0000${kind}`, { email: row.email, ...(name && { name }), kind });
  }
  const entries = String(text ?? '').split(/[\n,]+/).map(value => value.trim()).filter(Boolean);
  // The server permits one row per address and kind, so the duplicate key is the
  // pair, not the address alone: a Cc of the same mailbox is not a duplicate.
  const seen = new Set();
  const recipients = [];
  const errors = [];
  for (const value of entries) {
    if (value.length > MAX_EMAIL || !EMAIL.test(value)) {
      errors.push({ code: 'invalid', value });
      continue;
    }
    const lower = value.toLowerCase();
    const match = [...known.values()].find(row => String(row.email).toLowerCase() === lower);
    const kind = match?.kind ?? 'to';
    const key = `${lower}\u0000${kind}`;
    if (seen.has(key)) continue;
    seen.add(key);
    recipients.push({ email: match?.email ?? value, ...(match?.name && { name: match.name }), kind, ordinal: recipients.length });
  }
  if (recipients.length > MAX_RECIPIENTS) errors.push({ code: 'too_many', limit: MAX_RECIPIENTS });
  return { recipients, errors };
}

// Which summary the detail panel shows. `accepted` means every recipient was
// accepted, `unknown` means acceptance cannot be proven, `partial` means a
// mixed outcome the message-level summary reports as rejected, `rejected` means
// nothing was accepted, and `unsent` covers a message that never left. The
// message-level state is used only when the recipient rows carry no outcome,
// which is the case for the list endpoint.
export function messageSummaryKey(message, recipients) {
  const rows = Array.isArray(recipients) ? recipients
    : Array.isArray(message?.recipients) ? message.recipients : [];
  const states = rows.map(row => row?.delivery_state ?? row?.deliveryState)
    .filter(state => typeof state === 'string');
  if (states.length) {
    if (states.every(state => state === 'accepted')) return 'accepted';
    if (states.some(state => state === 'unknown')) return 'unknown';
    if (states.some(state => state === 'accepted')) return 'partial';
    if (states.some(state => state === 'rejected')) return 'rejected';
  }
  const state = deliveryState(message);
  if (state === 'accepted') return 'accepted';
  // A message left in `sending` beyond the threshold is visibly stuck; one
  // still inside the threshold and a genuine unknown are both unverifiable.
  if (state === 'sending' && message?.stuck_sending === true) return 'stuck';
  if (state === 'unknown' || state === 'sending') return 'unknown';
  if (state === 'rejected') return 'rejected';
  return 'unsent';
}
