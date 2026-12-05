# Client communication

A client message is a **first-class record scoped to one site**. It carries its
own recipients and a free reference to the site activity it talks about. This
slice defines the model, the validation and the site isolation; it does not send
anything. Draft, review and approval transitions belong to a later card, and so
does delivery.

## The model

| Table | What it holds |
|---|---|
| `client_messages` | Subject, body, locale, the optional activity reference, author and timestamps |
| `client_message_recipients` | The addresses of one message, each with a bucket and a display order |
| `client_message_templates` | Per-site, per-locale subject and body overrides |

`client_messages.activity_ref` is deliberately a free string: a WBS code, a
deviation code or a task id are all valid references, and the model validates
only its length. Binding it to one of those tables would make a message unable
to point at the other two, and the reference is prose, not a join.

`locale` is `it` or `en` and is enforced by a database check as well as by the
module.

## Why recipients have their own table

The sending slice needs a delivery outcome per recipient. Storing the recipients
in a JSON column would work until then, but adding per-recipient state later
would be a migration on a blob, with no constraint to keep the bucket and the
order meaningful. A row per recipient means the outcome column, the bucket
constraint and the stable order already exist.

`kind` is `to`, `cc` or `bcc`; `ordinal` is the position in which the composer
showed the recipient and it is preserved, so re-reading a message does not
reshuffle the addressees.

## Validation

Validation failures are `RepositoryError` values with status `400` and code
`VALIDATION_ERROR`. A message that does not exist, or that belongs to a site the
caller cannot reach, is `404` with code `MESSAGE_NOT_FOUND`.

| Field | Rule |
|---|---|
| `subject` | Required, 1–200 characters after trimming |
| `body` | Required, 1–20 000 characters |
| `locale` | `it` or `en` |
| `activity_ref` | Optional, at most 120 characters; whitespace-only becomes `null` |
| `recipients` | At least one, at most 50 in total |
| recipient email | One `@`, no spaces, a dot in the domain, at most 254 characters |
| recipient kind | `to`, `cc` or `bcc`, default `to` |
| recipient name | Optional, at most 120 characters |
| duplicates | The same address in the same bucket is refused; the same address in two buckets is allowed |
| direct recipients | At least one `to` is required |

## Site isolation

Every read and write goes through the caller's site membership. A message of
another site is not merely forbidden: `getClientMessage`,
`updateClientMessage` and `deleteClientMessage` return `404 MESSAGE_NOT_FOUND`,
so another site's id cannot be used to probe what exists. An update that names a
different `site_id` than the message's own is treated the same way and never
moves the record.

`listClientMessages` requires a site role on the requested site, so it answers
`403` for a site the caller does not belong to; it never returns rows from
another site.

## Templates

Built-in defaults for `progress_update` and `deviation_notice` live in code, in
both locales, with `{placeholder}` markers. `listClientMessageTemplates` merges
them with the site's rows: a site with no overrides still lists the defaults,
and an override replaces subject and body for that code and locale only.

`renderClientMessageTemplate(code, locale, values)` is pure and does not touch
the database. It replaces known placeholders and **leaves unknown ones visible**
rather than blanking them, so a missing value is a visible template defect
instead of an empty line. It returns `null` for a code and locale that have no
built-in default.

## Declared gaps

- **Nothing is sent.** There is no SMTP, relay or HTTP surface in this slice; the
  composer owns the routes.
- **No state machine.** A message has no draft/review/approved/queued state; that
  belongs to the transitions card.
- **No module key.** Client communication has no entry in the permission matrix
  yet, and this slice does not invent one because that changes the matrix.
  Authorization is the site role gate: every site role reads, owner and editor
  write and delete. A dedicated module key is a separate decision.
- **No UI and no application strings.** The interface and its IT/EN copy are not
  part of this slice.

## Module API

| Function | Purpose |
|---|---|
| `listClientMessages(db, { siteId }, user)` | Site-scoped list, newest first |
| `getClientMessage(db, messageId, user)` | One message; 404 across sites |
| `createClientMessage(db, input, user)` | Validate, then insert message and recipients |
| `updateClientMessage(db, messageId, input, user)` | Update fields and replace the recipient set atomically |
| `deleteClientMessage(db, messageId, user)` | Owner or editor only |
| `listClientMessageTemplates(db, { siteId }, user)` | Defaults merged under site overrides |
| `upsertClientMessageTemplate(db, input, user)` | Create or replace one site override |
| `renderClientMessageTemplate(code, locale, values)` | Pure placeholder rendering |

## Concurrent edits

A partial update changes only the fields it names, which means two writers can
otherwise undo each other: one sends only the recipients, the other only the
subject, and whichever writes last restores its own copy of every other field.

Every message carries a `version`. An update reads it, writes with
`WHERE version = ?` and increments it; if another writer got there first the
count is zero and the call fails with `MESSAGE_CONFLICT` (409) instead of
silently winning. A caller may pin the version it displayed by passing
`version`, which turns a stale screen into an explicit conflict too.
