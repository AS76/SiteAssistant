# Client communication

A client message is a **first-class record scoped to one site**. It carries its
own recipients and a free reference to the site activity it talks about. This
slice defines the model, the validation, the site isolation and the review
lifecycle; it does not send anything. Delivery belongs to the next card and will
read this state to refuse a message that never reached approval.

## The model

| Table | What it holds |
|---|---|
| `client_messages` | Subject, body, locale, the optional activity reference, state, approval, author and timestamps |
| `client_message_recipients` | The addresses of one message, each with a bucket and a display order |
| `client_message_templates` | Per-site, per-locale subject and body overrides |
| `client_message_state_events` | The append-only history of the message's state transitions |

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
caller cannot reach, is `404` with code `MESSAGE_NOT_FOUND`. A write the current
state does not accept is `409`, with `CLIENT_MESSAGE_TRANSITION` for a transition
the lifecycle does not allow and `CLIENT_MESSAGE_LOCKED` for an edit or delete
the state freezes; see *Review and approval*.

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
`updateClientMessage`, `deleteClientMessage`, `transitionClientMessage` and
`listClientMessageStateEvents` return `404 MESSAGE_NOT_FOUND`, so another site's
id cannot be used to probe what exists. An update that names a different
`site_id` than the message's own is treated the same way and never moves the
record.

`listClientMessages` requires a site role on the requested site, so it answers
`403` for a site the caller does not belong to; it never returns rows from
another site.

A transition answers `404` for another site's message before it judges the role
or the note, so a rejected transition never confirms that the message exists
somewhere else.

## Review and approval

A message cannot be sent from the state it was written in. It starts as `draft`
and moves through a fixed set of transitions; any other combination is refused
with `409 CLIENT_MESSAGE_TRANSITION`.

| To | From | Who (site role) | Extra |
|---|---|---|---|
| `in_review` | `draft` | owner, editor | The author's side sends for review |
| `approved` | `in_review` | owner | Sets `approved_at` and `approved_by` |
| `rejected` | `in_review` | owner | A note of at least 3 characters is required |
| `draft` | `rejected` | owner, editor | Rework |
| `cancelled` | `draft`, `in_review`, `rejected` | owner, editor | The message is closed |

Two rules follow from the table:

- **An editor cannot approve.** The author's side may send for review, but
  approval and rejection are the owner's, so the reviewer is never the author's
  proxy.
- **An approved message is frozen.** No transition leaves `approved`; editing
  and deleting it are refused too. A change means a new message. This is the
  point of the lifecycle, not an implementation detail.

Every transition appends one row to `client_message_state_events` with the
previous state, the new state, the actor and the instant, plus the note when
there is one. The same transaction also writes a `client_message` audit event
through the existing audit writer, so the state table is the message's own
history and the audit event is the cross-entity trail; neither is written
without the other.

The history is append-only. A later act is a new row, and a direct update or
delete of a row is refused by the database while the message it belongs to
exists. The one deletion that is possible is the message's own: deleting the
message removes its history through the foreign key cascade, because a history
whose subject no longer exists has no reader.

### What the state allows

| State | Edit | Delete |
|---|---|---|
| `draft` | Allowed | Allowed (owner, editor) |
| `in_review` | Refused, `409 CLIENT_MESSAGE_LOCKED` | Refused, `409 CLIENT_MESSAGE_LOCKED` |
| `approved` | Refused, `409 CLIENT_MESSAGE_LOCKED` | Refused, `409 CLIENT_MESSAGE_LOCKED` |
| `rejected` | Allowed | Allowed (owner, editor) |
| `cancelled` | Refused, `409 CLIENT_MESSAGE_LOCKED` | Allowed, owner only |

The recipient set follows the message body: an edit in `in_review` is refused
whether it changes the subject, the body or the addressees, because the reviewer
must see exactly what was sent for review.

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
  composer owns the routes. Delivery is the next card and must refuse a message
  that is not `approved`.
- **No HTTP route and no UI.** The transitions, the history and the audit event
  exist as module functions only; the interface and its IT/EN copy are not part
  of this slice.
- **No module key.** Client communication has no entry in the permission matrix
  yet, and this slice does not invent one because that changes the matrix.
  Authorization is the site role gate: every site role reads, owner and editor
  write, and the transitions use the owner/editor split above. A dedicated
  module key is a separate decision.
- **Approval is a role, not a declaration.** The owner approves; there is no
  separate signature, timestamp authority or delivery receipt, and no
  distinction between "approved internally" and "approved for this recipient
  set". Those belong to delivery.

## Module API

The review functions live in `server/client-messages.mjs` next to the edit and
delete rules they constrain. The state check is part of `updateClientMessage`
and `deleteClientMessage`, so splitting the transitions into their own file
would only duplicate the lookup, the validation and the site gate.

| Function | Purpose |
|---|---|
| `listClientMessages(db, { siteId }, user)` | Site-scoped list, newest first |
| `getClientMessage(db, messageId, user)` | One message, with its state; 404 across sites |
| `createClientMessage(db, input, user)` | Validate, then insert message and recipients |
| `updateClientMessage(db, messageId, input, user)` | Update fields and replace the recipient set atomically, if the state allows it |
| `deleteClientMessage(db, messageId, user)` | Owner or editor; owner only when cancelled |
| `transitionClientMessage(db, messageId, { to, note }, user)` | Move the state, append the history row and the audit event |
| `listClientMessageStateEvents(db, messageId, user)` | The message's own transition history, oldest first |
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

A transition increments the same version and names the state it read in its
`WHERE` clause. Two callers who both saw `in_review` cannot both move the
message: the second gets `409 CLIENT_MESSAGE_TRANSITION` rather than a second
move from a state that no longer exists.
