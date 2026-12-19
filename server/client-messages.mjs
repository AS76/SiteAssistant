// Client messages: a message is a first-class, site-scoped record with its
// recipients and a free reference to the site activity it talks about.
// Templates are per site and per locale, with in-code defaults so a site that
// has never written one still lists something usable.
//
// A message also has a review lifecycle: draft, in_review, approved, rejected
// and cancelled. It cannot be sent from the state it was written in, and an
// approved message is frozen, so the review gate is the whole point of the
// state machine. Every transition is appended to the message's own history and
// to the audit trail from the same transaction.
//
// Nothing is sent from this module: delivery reads this state and lives in
// server/client-message-delivery.mjs.

import { randomUUID } from 'node:crypto';
import { appendAuditEvent } from './audit.mjs';
import { RepositoryError, ROLES, requireRole, removeClientMessageAttachments } from './repository.mjs';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const LOCALES = ['it', 'en'];
const RECIPIENT_KINDS = ['to', 'cc', 'bcc'];
const MAX_RECIPIENTS = 50;
const MAX_EMAIL = 254;
const MAX_NAME = 120;
const MAX_ACTIVITY_REF = 120;
const MAX_CODE = 60;
const MAX_SUBJECT = 200;
const MAX_BODY = 20000;
const MAX_NOTE = 2000;
const NOTE_MIN = 3;
// A delivery claimed into `sending` without an outcome for longer than this is
// visible as stuck and can only be closed by the site owner, explicitly: the
// threshold is computed from `updated_at`, which the claim stamps with its own
// instant. No timer acts on it.
export const STUCK_SENDING_MS = 15 * 60 * 1000;
export function stuckSendingCutoff(now = Date.now()) {
  return new Date(now - STUCK_SENDING_MS).toISOString();
}
export function isStuckSending(message, now = Date.now()) {
  if (!message || message.delivery_state !== 'sending') return false;
  const at = Date.parse(message.updated_at);
  return Number.isFinite(at) && at <= now - STUCK_SENDING_MS;
}
const withStuckSending = row => ({ ...row, stuck_sending: isStuckSending(row) });

// The message state machine, keyed by target state. `from` lists the states a
// message may be moved from and `roles` the site roles allowed to do it.
// Approval is missing from every `from` list on purpose: an approved message is
// final, and a change means a new message. An editor may send for review but
// not approve, because the reviewer cannot be the author's proxy.
const TRANSITIONS = new Map([
  ['in_review', { from: ['draft'], roles: ['owner', 'editor'] }],
  ['approved', { from: ['in_review'], roles: ['owner'] }],
  ['rejected', { from: ['in_review'], roles: ['owner'], requiresNote: true }],
  ['draft', { from: ['rejected'], roles: ['owner', 'editor'] }],
  ['cancelled', { from: ['draft', 'in_review', 'rejected'], roles: ['owner', 'editor'] }],
]);
// What may still be edited: the states in which the message is still its
// author's draft. In review it is the reviewer's copy, and cancelled is closed.
const EDITABLE = ['draft', 'rejected'];
// What may still be deleted. An approved message is evidence and an in-review
// one is being read by someone who must not find it gone.
const DELETABLE = ['draft', 'rejected', 'cancelled'];

// Client-facing communication has no module key of its own in the permission
// matrix yet. Inventing one here would change the matrix, so this slice uses
// the site role gate: every site role reads, owner and editor write.
const WRITE_ROLES = ['owner', 'editor'];

const invalid = (message, code = 'VALIDATION_ERROR') => new RepositoryError(400, message, code);
const missing = () => new RepositoryError(404, 'Unknown client message.', 'MESSAGE_NOT_FOUND');
// The message is in a state that does not accept the write. It is a conflict,
// not a permission problem: the caller may be allowed to edit messages, just
// not this one while it is where it is.
const locked = state => new RepositoryError(409,
  `The message cannot be changed while it is ${state}.`, 'CLIENT_MESSAGE_LOCKED');
const transitionError = (from, to) => new RepositoryError(409,
  `Transition from ${from} to ${to} is not allowed.`, 'CLIENT_MESSAGE_TRANSITION');
// The audit snapshot is the persisted message, without its recipients: the
// transition moved the state, and listing every address again would bury that.
const auditSnapshot = ({ recipients, ...row }) => row;

function validId(value, field) {
  if (typeof value !== 'string' || !uuid.test(value)) throw invalid(`Invalid ${field}.`);
  return value.toLowerCase();
}

function text(value, field, { max = MAX_SUBJECT, min = 1 } = {}) {
  if (typeof value !== 'string') throw invalid(`${field} is required.`);
  const trimmed = value.trim();
  if (trimmed.length < min) throw invalid(`${field} is required.`);
  if (trimmed.length > max) throw invalid(`${field} is too long.`);
  return trimmed;
}

function optionalText(value, field, max) {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') throw invalid(`Invalid ${field}.`);
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (trimmed.length > max) throw invalid(`${field} is too long.`);
  return trimmed;
}

function bodyText(value) {
  if (typeof value !== 'string' || !value.trim()) throw invalid('body is required.');
  if (value.length > MAX_BODY) throw invalid('body is too long.');
  return value;
}

function localeValue(value) {
  if (!LOCALES.includes(value)) throw invalid('locale must be it or en.');
  return value;
}

function codeValue(value) {
  const code = text(value, 'code', { max: MAX_CODE }).toLowerCase();
  if (!/^[a-z0-9][a-z0-9_-]*$/.test(code)) throw invalid('Invalid code.');
  return code;
}

function recipientList(value) {
  if (!Array.isArray(value) || value.length === 0) throw invalid('At least one recipient is required.');
  if (value.length > MAX_RECIPIENTS) throw invalid(`At most ${MAX_RECIPIENTS} recipients are allowed.`);
  const seen = new Set();
  let to = 0;
  const recipients = value.map((entry, ordinal) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) throw invalid('Invalid recipient.');
    const email = text(entry.email, 'recipient email', { max: MAX_EMAIL });
    if (!EMAIL.test(email)) throw invalid(`Invalid recipient email: ${email}.`);
    const kind = entry.kind === undefined || entry.kind === null ? 'to' : String(entry.kind).trim().toLowerCase();
    if (!RECIPIENT_KINDS.includes(kind)) throw invalid('Recipient kind must be to, cc or bcc.');
    const key = `${email.toLowerCase()}\u0000${kind}`;
    if (seen.has(key)) throw invalid(`Duplicate recipient for ${kind}: ${email}.`);
    seen.add(key);
    if (kind === 'to') to += 1;
    return { email, name: optionalText(entry.name, 'recipient name', MAX_NAME), kind, ordinal };
  });
  if (to === 0) throw invalid('At least one direct (to) recipient is required.');
  return recipients;
}

function messageFields(input) {
  return {
    subject: text(input.subject, 'subject'),
    body: bodyText(input.body),
    locale: localeValue(input.locale),
    activity_ref: optionalText(input.activity_ref, 'activity reference', MAX_ACTIVITY_REF),
  };
}

async function findMessage(db, messageId, user) {
  const id = validId(messageId, 'message id');
  return db.get(`SELECT m.* FROM client_messages m
    JOIN accessible_site_members a ON a.site_id = m.site_id AND a.user_id = ?
    WHERE m.id = ?`, user.id, id);
}

async function recipientsOf(db, messageIds) {
  if (!messageIds.length) return new Map();
  const placeholders = messageIds.map(() => '?').join(', ');
  const rows = await db.all(`SELECT id, message_id, email, name, kind, ordinal
    FROM client_message_recipients WHERE message_id IN (${placeholders})
    ORDER BY message_id, ordinal`, ...messageIds);
  const grouped = new Map(messageIds.map(id => [id, []]));
  for (const row of rows) grouped.get(row.message_id)?.push(row);
  return grouped;
}

async function readMessage(db, id) {
  const row = await db.get('SELECT * FROM client_messages WHERE id = ?', id);
  if (!row) throw missing();
  const recipients = (await recipientsOf(db, [id])).get(id) ?? [];
  return { ...row, recipients };
}

async function insertRecipients(db, messageId, recipients) {
  for (const recipient of recipients) {
    await db.run(`INSERT INTO client_message_recipients (id, message_id, email, name, kind, ordinal)
      VALUES (?, ?, ?, ?, ?, ?)`,
    randomUUID(), messageId, recipient.email, recipient.name, recipient.kind, recipient.ordinal);
  }
}

export async function listClientMessages(db, { siteId } = {}, user) {
  const site = validId(siteId, 'site_id');
  await requireRole(db, site, user, ROLES);
  const rows = await db.all(`SELECT * FROM client_messages WHERE site_id = ?
    ORDER BY created_at DESC, id DESC`, site);
  const recipients = await recipientsOf(db, rows.map(row => row.id));
  return rows.map(row => withStuckSending({ ...row, recipients: recipients.get(row.id) ?? [] }));
}

export async function getClientMessage(db, messageId, user) {
  const row = await findMessage(db, messageId, user);
  if (!row) throw missing();
  await requireRole(db, row.site_id, user, ROLES);
  const recipients = (await recipientsOf(db, [row.id])).get(row.id) ?? [];
  return withStuckSending({ ...row, recipients });
}

export async function createClientMessage(db, input = {}, user) {
  const site = validId(input.site_id, 'site_id');
  const fields = messageFields(input);
  const recipients = recipientList(input.recipients);
  return db.transaction(async tx => {
    await requireRole(tx, site, user, WRITE_ROLES);
    const id = randomUUID();
    const now = new Date().toISOString();
    await tx.run(`INSERT INTO client_messages
      (id, site_id, subject, body, locale, activity_ref, created_by, created_at, updated_at, version)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0)`,
    id, site, fields.subject, fields.body, fields.locale, fields.activity_ref, user.id, now, now);
    await insertRecipients(tx, id, recipients);
    return readMessage(tx, id);
  });
}

// The recipient set is replaced as a whole inside the same transaction: a
// partial failure leaves the old set in place, never half of the new one.
export async function updateClientMessage(db, messageId, input = {}, user) {
  return db.transaction(async tx => {
    const existing = await findMessage(tx, messageId, user);
    if (!existing) throw missing();
    await requireRole(tx, existing.site_id, user, WRITE_ROLES);
    // The reviewer must see what was sent for review, approval is final and a
    // cancelled message is closed. The recipient set follows the body, because
    // changing who receives a message changes the message.
    if (!EDITABLE.includes(existing.state)) throw locked(existing.state);
    // A site id in the payload can never move a message to another site: it is
    // a 404, not a permission error, so the other site is not even confirmed.
    if (input.site_id !== undefined && validId(input.site_id, 'site_id') !== existing.site_id) throw missing();

    const fields = {
      subject: input.subject === undefined ? existing.subject : text(input.subject, 'subject'),
      body: input.body === undefined ? existing.body : bodyText(input.body),
      locale: input.locale === undefined ? existing.locale : localeValue(input.locale),
      activity_ref: input.activity_ref === undefined
        ? existing.activity_ref
        : optionalText(input.activity_ref, 'activity reference', MAX_ACTIVITY_REF),
    };
    const recipients = input.recipients === undefined
      ? null
      : recipientList(input.recipients);
    if (input.version !== undefined && Number(input.version) !== Number(existing.version)) {
      throw new RepositoryError(409, 'The message changed while you were editing it.', 'MESSAGE_CONFLICT');
    }

    const now = new Date().toISOString();
    // The update names the version it read. If another writer got there first the
    // count is zero and this is a conflict, not a silent restore of older values:
    // a partial update on PostgreSQL could otherwise undo the other writer's field.
    const result = await tx.run(`UPDATE client_messages
      SET subject = ?, body = ?, locale = ?, activity_ref = ?, updated_at = ?, version = version + 1
      WHERE id = ? AND site_id = ? AND version = ?`,
    fields.subject, fields.body, fields.locale, fields.activity_ref, now, existing.id, existing.site_id, existing.version);
    if (Number(result?.rowCount ?? 1) === 0) {
      throw new RepositoryError(409, 'The message changed while you were editing it.', 'MESSAGE_CONFLICT');
    }
    if (recipients) {
      await tx.run('DELETE FROM client_message_recipients WHERE message_id = ?', existing.id);
      await insertRecipients(tx, existing.id, recipients);
    }
    return readMessage(tx, existing.id);
  });
}

export async function deleteClientMessage(db, messageId, user, storage = null) {
  const deleted = await db.transaction(async tx => {
    const existing = await findMessage(tx, messageId, user);
    if (!existing) throw missing();
    // A cancelled message is already closed, and withdrawing it is a decision
    // of the site owner, not of the editor who wrote it.
    await requireRole(tx, existing.site_id, user, existing.state === 'cancelled' ? ['owner'] : WRITE_ROLES);
    if (!DELETABLE.includes(existing.state)) throw locked(existing.state);
    // The site lock comes before the message write, matching deleteAttachment()
    // and the attachment upload: a message-then-site order deadlocks two
    // concurrent deletes on PostgreSQL, which aborts one with a 500.
    await tx.run('UPDATE sites SET id = id WHERE id = ?', existing.site_id);
    // The delete names the state and version it read. Without that, a draft read
    // here could be approved by another transaction before this statement runs,
    // and the frozen approval would be deleted by a write that never saw it.
    const removed = await tx.run(`DELETE FROM client_messages
      WHERE id = ? AND site_id = ? AND state = ? AND version = ?`,
    existing.id, existing.site_id, existing.state, existing.version);
    if (Number(removed?.rowCount ?? 1) === 0) throw locked(existing.state);
    // The message owns at most one document. Removing the message removes the
    // document in the same transaction; the blob goes after commit.
    const locators = await removeClientMessageAttachments(tx, existing.id, existing.site_id);
    return { id: existing.id, site_id: existing.site_id, locators };
  });
  for (const locator of deleted.locators) {
    try { await storage?.delete(locator); }
    catch { console.error('Client message attachment cleanup failed.'); }
  }
  return { id: deleted.id, site_id: deleted.site_id };
}

// Move a message through the review lifecycle. The state, the message's own
// history row and the cross-entity audit event are one act: they are written in
// one transaction, so a failed audit insert leaves the state where it was.
export async function transitionClientMessage(db, messageId, input = {}, user) {
  if (!user?.id) throw new RepositoryError(401, 'Authentication required.', 'UNAUTHENTICATED');
  const to = typeof input.to === 'string' ? input.to.trim() : '';
  const rule = TRANSITIONS.get(to);
  // An unknown target is a broken request, not a fact about a message, so it is
  // rejected before the message is looked up.
  if (!rule) throw invalid('to must be in_review, approved, rejected, draft or cancelled.');
  if (input.note !== undefined && input.note !== null && typeof input.note !== 'string') {
    throw invalid('Invalid note.');
  }
  const note = optionalText(input.note, 'note', MAX_NOTE);
  return db.transaction(async tx => {
    // The lookup is the site gate: a message of another site is 404 here, for
    // every transition, before the role or the note is judged.
    const existing = await findMessage(tx, messageId, user);
    if (!existing) throw missing();
    if (!rule.from.includes(existing.state)) throw transitionError(existing.state, to);
    // A caller may pin the revision it reviewed. Without this check a stale
    // approval survives a reject-and-rework cycle, because the state returns to
    // in_review while the text underneath it has been replaced.
    if (input.version !== undefined && Number(input.version) !== Number(existing.version)) {
      throw transitionError(existing.state, to);
    }
    await requireRole(tx, existing.site_id, user, rule.roles);
    if (rule.requiresNote && (!note || note.length < NOTE_MIN)) {
      throw invalid(`A rejection note of at least ${NOTE_MIN} characters is required.`);
    }

    const at = new Date().toISOString();
    const approving = to === 'approved';
    // The update names the state it read: if another transition got there first
    // the count is zero and this is a conflict, not a second move from a state
    // the caller no longer holds.
    // State alone is not enough: a rejection and rework can return the message to
    // the same state, and a stale approval would then freeze the replacement text
    // rather than the revision it actually read. The version closes that window.
    const result = await tx.run(`UPDATE client_messages
      SET state = ?, approved_at = ?, approved_by = ?, updated_at = ?, version = version + 1
      WHERE id = ? AND site_id = ? AND state = ? AND version = ?`,
    to, approving ? at : existing.approved_at, approving ? user.id : existing.approved_by,
    at, existing.id, existing.site_id, existing.state, existing.version);
    if (Number(result?.rowCount ?? 1) === 0) throw transitionError(existing.state, to);
    await tx.run(`INSERT INTO client_message_state_events
      (id, message_id, from_state, to_state, actor, at, note) VALUES (?, ?, ?, ?, ?, ?, ?)`,
    randomUUID(), existing.id, existing.state, to, user.id, at, note);
    const after = await readMessage(tx, existing.id);
    // The id is the message's own history; this is the trail across entities.
    await appendAuditEvent(tx, {
      entityType: 'client_message', action: 'update',
      before: auditSnapshot(existing), after: auditSnapshot(after), actor: user.id, at, note,
    });
    return after;
  });
}

// The message's own history, oldest first. Whoever may read the message may read
// how it got where it is.
export async function listClientMessageStateEvents(db, messageId, user) {
  const existing = await findMessage(db, messageId, user);
  if (!existing) throw missing();
  await requireRole(db, existing.site_id, user, ROLES);
  return await db.all(`SELECT e.id, e.message_id, e.from_state, e.to_state, e.actor, u.name AS actor_name, e.at, e.note
    FROM client_message_state_events e LEFT JOIN users u ON u.id = e.actor
    WHERE e.message_id = ? ORDER BY e.at, e.id`, existing.id);
}

// Built-in templates exist so a site with no overrides still has something to
// start from. They are constants, never rows: an override is a row.
const DEFAULT_TEMPLATES = Object.freeze({
  progress_update: Object.freeze({
    it: Object.freeze({
      subject: 'Aggiornamento avanzamento – {site}',
      body: 'Buongiorno,\n\naggiornamento sull\'avanzamento del cantiere {site} al {date}.\n\n{summary}\n\nRiferimento attività: {activity_ref}\n\nCordiali saluti',
    }),
    en: Object.freeze({
      subject: 'Progress update – {site}',
      body: 'Hello,\n\nhere is the progress update for the site {site} as of {date}.\n\n{summary}\n\nActivity reference: {activity_ref}\n\nBest regards',
    }),
  }),
  deviation_notice: Object.freeze({
    it: Object.freeze({
      subject: 'Segnalazione deviazione – {site}',
      body: 'Buongiorno,\n\nsi segnala una deviazione sul cantiere {site} in data {date}.\n\nDescrizione: {summary}\nRiferimento: {activity_ref}\n\nCordiali saluti',
    }),
    en: Object.freeze({
      subject: 'Deviation notice – {site}',
      body: 'Hello,\n\na deviation on the site {site} is notified on {date}.\n\nDescription: {summary}\nReference: {activity_ref}\n\nBest regards',
    }),
  }),
});

export async function listClientMessageTemplates(db, { siteId } = {}, user) {
  const site = validId(siteId, 'site_id');
  await requireRole(db, site, user, ROLES);
  const rows = await db.all(`SELECT id, site_id, code, locale, subject, body, updated_at
    FROM client_message_templates WHERE site_id = ?`, site);
  const overrides = new Map(rows.map(row => [`${row.code}\u0000${row.locale}`, row]));
  const codes = [...new Set([...Object.keys(DEFAULT_TEMPLATES), ...rows.map(row => row.code)])].sort();
  const templates = [];
  for (const code of codes) {
    for (const locale of LOCALES) {
      const row = overrides.get(`${code}\u0000${locale}`);
      const fallback = DEFAULT_TEMPLATES[code]?.[locale];
      if (!row && !fallback) continue;
      templates.push({
        id: row?.id ?? null,
        site_id: site,
        code,
        locale,
        subject: row?.subject ?? fallback.subject,
        body: row?.body ?? fallback.body,
        updated_at: row?.updated_at ?? null,
        source: row ? 'site' : 'default',
      });
    }
  }
  return templates;
}

export async function upsertClientMessageTemplate(db, input = {}, user) {
  const site = validId(input.site_id, 'site_id');
  const code = codeValue(input.code);
  const locale = localeValue(input.locale);
  const subject = text(input.subject, 'subject');
  const body = bodyText(input.body);
  return db.transaction(async tx => {
    await requireRole(tx, site, user, WRITE_ROLES);
    const now = new Date().toISOString();
    // The conflict target is the table's own unique key, so a site can never
    // end up with two templates for the same code and locale.
    await tx.run(`INSERT INTO client_message_templates
      (id, site_id, code, locale, subject, body, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (site_id, code, locale) DO UPDATE SET
        subject = excluded.subject, body = excluded.body, updated_at = excluded.updated_at`,
    randomUUID(), site, code, locale, subject, body, now);
    const row = await tx.get(`SELECT id, site_id, code, locale, subject, body, updated_at
      FROM client_message_templates WHERE site_id = ? AND code = ? AND locale = ?`, site, code, locale);
    return { ...row, source: 'site' };
  });
}

// Pure and database-free: unknown placeholders stay visible instead of being
// blanked, so a missing value is an obvious template defect, not an empty line.
export function renderClientMessageTemplate(code, locale, values = {}) {
  if (typeof code !== 'string') return null;
  const template = DEFAULT_TEMPLATES[code.trim().toLowerCase()]?.[locale];
  if (!template) return null;
  const fill = text => text.replace(/\{([a-zA-Z0-9_]+)\}/g, (placeholder, key) => {
    const value = values?.[key];
    return value === undefined || value === null ? placeholder : String(value);
  });
  return {
    code: code.trim().toLowerCase(),
    locale,
    subject: fill(template.subject),
    body: fill(template.body),
  };
}
