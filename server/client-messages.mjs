// Client messages: a message is a first-class, site-scoped record with its
// recipients and a free reference to the site activity it talks about.
// Templates are per site and per locale, with in-code defaults so a site that
// has never written one still lists something usable.
//
// Nothing is sent in this slice. Draft/review/approval and delivery belong to
// later cards: there is no state machine, no SMTP and no HTTP route here.

import { randomUUID } from 'node:crypto';
import { RepositoryError, ROLES, requireRole } from './repository.mjs';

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

// Client-facing communication has no module key of its own in the permission
// matrix yet. Inventing one here would change the matrix, so this slice uses
// the site role gate: every site role reads, owner and editor write.
const WRITE_ROLES = ['owner', 'editor'];

const invalid = (message, code = 'VALIDATION_ERROR') => new RepositoryError(400, message, code);
const missing = () => new RepositoryError(404, 'Unknown client message.', 'MESSAGE_NOT_FOUND');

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
  return rows.map(row => ({ ...row, recipients: recipients.get(row.id) ?? [] }));
}

export async function getClientMessage(db, messageId, user) {
  const row = await findMessage(db, messageId, user);
  if (!row) throw missing();
  await requireRole(db, row.site_id, user, ROLES);
  const recipients = (await recipientsOf(db, [row.id])).get(row.id) ?? [];
  return { ...row, recipients };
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

export async function deleteClientMessage(db, messageId, user) {
  return db.transaction(async tx => {
    const existing = await findMessage(tx, messageId, user);
    if (!existing) throw missing();
    await requireRole(tx, existing.site_id, user, WRITE_ROLES);
    await tx.run('DELETE FROM client_messages WHERE id = ? AND site_id = ?', existing.id, existing.site_id);
    return { id: existing.id, site_id: existing.site_id };
  });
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
