# Client communication

A client message is a **first-class record scoped to one site**. It carries its
own recipients and a free reference to the site activity it talks about. This
slice defines the model, the validation, the site isolation, the review
lifecycle and the delivery of an approved message, exposes them over HTTP, and
gives them a working screen. The HTTP contract is the boundary between the
server rules and the interface that drives them.

## The model

| Table | What it holds |
|---|---|
| `client_messages` | Subject, body, locale, the optional activity reference, state, approval, the delivery summary, sender and timestamps |
| `client_message_recipients` | The addresses of one message, each with a bucket, a display order and its own delivery outcome |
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
order meaningful. A row per recipient means the outcome columns, the bucket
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

Over HTTP the site is always the one in the path. A write whose body carries a
`site_id` that disagrees with the path is refused with `400 VALIDATION_ERROR`
before the module is called: a payload cannot move a record or act on another
site. A direct module call keeps the rule above.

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

## Delivery

`sendClientMessage(db, messageId, { mailer }, user)` hands an approved message
to the mail transport exactly once. It reads the message through the same site
gate as every other function: a message of another site is `404`, and the caller
must be `owner` or `editor`. It then applies three gates before anything leaves
the process.

| Situation | Result |
|---|---|
| The message is not `approved` (draft, in review, rejected, cancelled) | `409 CLIENT_MESSAGE_NOT_APPROVED` |
| The message was already accepted by the transport | `409 CLIENT_MESSAGE_ALREADY_SENT` |
| Another sender holds the claim, or a previous attempt left the message rejected or unknown | `409 CLIENT_MESSAGE_DELIVERY_CONFLICT` |

The claim is **one conditional update** that moves the message from `unsent` to
`sending` and stamps `sent_at` and `sent_by`. Its `WHERE` clause names the state
and the delivery state it read, so of two senders exactly one wins; the loser
gets the conflict above. The claim is committed before the network call starts:
a database transaction never waits on SMTP or on the relay.

Delivery is then **one message per recipient**. The transport signatures accept
a single mailbox in `to`, not a header list, so a comma-joined recipient list is
not an option here; the `to`, `cc` and `bcc` distinction stays in the recipient
rows. This also guarantees that a `bcc` address never appears in a visible
`To` or `Cc` header: it is only ever the envelope of its own delivery.

The body is plain text. The transport requires an HTML alternative, so the
module sends the text as `text` and an HTML `<p>` wrapper with the same escaping
rule used by the authentication templates; the body is never interpreted as
markup. Nothing here invents a template: rendering happens before the message is
created.

The outcome is recorded per recipient, mirroring the invitation flow:

- no throw means **accepted**, and the transport receipt's message id is kept;
- `MailOutcomeUnknownError` means **unknown**: acceptance could not be proven;
- any other throw means **rejected**, with a stable error code and no transport
  text;
- `delivered_at` is set only for an accepted recipient. An unknown outcome never
  claims one.

The message summary follows from the recipients: `accepted` only if every
recipient was accepted, `unknown` if any recipient is unknown, and `rejected`
otherwise. A mixed result therefore stays `rejected` at message level while the
recipient rows keep which addresses were accepted; the summary never claims that
the whole audience received the message.

The network call and the outcome writes are **separate transactions** on
purpose. The claim is what prevents a second send; the outcome write names each
recipient id, so repeating it lands on the same rows instead of creating new
ones. If the process dies between the claim and the outcome, the message stays
`sending` and is not sendable again: it is neither reported as sent nor silently
retried. The claim stamps `updated_at` with the instant it entered `sending`;
after fifteen minutes without an outcome the message is reported as
`stuck_sending` and can be closed by an explicit site-owner action (see
*Recovery of a stuck delivery*).

`retryClientMessage(db, messageId, { mailer, version }, user)` is the explicit
retry for a **rejected** delivery. It applies the same site gate and the same
`owner`/`editor` roles as a send, then refuses every other delivery state:

| Delivery state | Result |
|---|---|
| `accepted` | `409 CLIENT_MESSAGE_ALREADY_SENT` |
| `unknown` | `409 CLIENT_MESSAGE_DELIVERY_UNKNOWN`; a resend could duplicate a delivery that may already have happened, so a person decides |
| `unsent` | `409 CLIENT_MESSAGE_DELIVERY_CONFLICT` |
| `sending` | `409 CLIENT_MESSAGE_DELIVERY_CONFLICT`; another caller holds the claim, and a row stuck beyond the threshold is closed by the owner instead of retried |
| `rejected` | Retried |

The claim is again one conditional update, `rejected -> sending`, committed
before the network call. Of two retries exactly one wins; the loser gets the
conflict. Only the recipient rows whose last outcome was `rejected` are sent
again. An accepted recipient is never touched: its state, `delivery_attempts`
and receipt stay as they were. The message summary is then recomputed over the
complete recipient set with the same rule as the first send.

The retry writes one advisory audit event whose note says it is a retry and how
many recipients it covers, for example `Delivery retry accepted for 1 of 2
recipients.` It does not advance the message `version`: the approved content did
not change, and the delivery summary is not part of the reviewed revision. The
original `sent_at` and `sent_by` stay as the record of the first handoff; each
recipient row counts its own attempts.

There is no automatic retry, no timer and no background queue. A retry happens
only when a person calls the route or the screen's **Retry** button.

### Recovery of a stuck delivery

`closeStuckClientMessage(db, messageId, { siteId }, user)` is the explicit
recovery for a delivery left in `sending` beyond the threshold. It is available
only to the **site owner**, uses the same site gate as the other functions, and
applies to an approved message whose `delivery_state` is `sending` and whose
`updated_at` is at least fifteen minutes old. No migration or extra column is
involved: the claim stamps the existing `updated_at` column with the instant it
enters `sending`, and the retry claim does the same, so the age of the current
claim is always readable.

The close moves the message to `unknown` with one conditional update whose
`WHERE` clause repeats the `sending` state, the site, the approved state and the
age threshold. If an outcome was recorded concurrently, or the row is still
inside the threshold, the update matches nothing and the call is refused with
`409 CLIENT_MESSAGE_DELIVERY_NOT_STUCK`; an outcome already recorded is never
overwritten. Recipient rows already `accepted` are left exactly as they are,
receipt included; every other recipient row becomes `unknown`, because the
interrupted attempt may have reached that address. The operation never sends
mail and writes one advisory audit event, entity type `client_message`, action
`update`, naming that a stuck delivery was closed as unknown for the recipient
count.

The `unknown` state is out of scope for this action: rows already in `unknown`
are never touched, because a resend could duplicate a delivery that may already
have happened. Bounce handling remains a separate flow.

Every claimed send writes one advisory audit event, entity type
`client_message`, action `update`, with the summary state and the recipient
count in the note. Per-recipient audit rows are not written: the recipient table
is the detailed record. A send that never claimed the message writes no audit
event.

`listClientMessageDeliveries(db, messageId, user)` returns the message with its
delivery summary and one entry per recipient carrying `delivery_state`,
`delivery_attempts`, `last_delivery_error`, `acceptance_message_id` and
`delivered_at`. It uses the same site gate, so another site's message is a `404`.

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


## HTTP contract

The routes live in the site-scoped block of `server/http.mjs`, next to the KPI
routes. They add no authorization of their own: each one calls the module, and
the module's `requireRole` is the access rule. The collection is gated on the
site in the path; the routes for one message authorize on the message's own
site, as the modules do, so a message of a site the caller cannot reach is a
`404`. On create, update and template upsert the path still owns the site: a
body `site_id` that disagrees is refused with `400 VALIDATION_ERROR` before the
module is called. The mail transport is the server's existing `mailer` option,
the same one the authentication mail uses.

| Method and path | Purpose | Success |
|---|---|---|
| `GET /api/sites/:siteId/client-messages` | List, newest first | `200` |
| `POST /api/sites/:siteId/client-messages` | Create a message | `201` |
| `GET /api/sites/:siteId/client-messages/:id` | Read one message | `200` |
| `PATCH /api/sites/:siteId/client-messages/:id` | Partial update | `200` |
| `DELETE /api/sites/:siteId/client-messages/:id` | Delete a message | `200` |
| `POST /api/sites/:siteId/client-messages/:id/transition` | Move the state with `{ to, note?, version? }` | `200` |
| `POST /api/sites/:siteId/client-messages/:id/send` | Send an approved message, body `{ version? }` | `200` |
| `POST /api/sites/:siteId/client-messages/:id/retry` | Retry a rejected delivery, body `{ version? }` | `200` |
| `POST /api/sites/:siteId/client-messages/:id/close-stuck` | Close a stuck `sending` delivery as `unknown`, owner only, body `{ site_id? }` | `200` |
| `GET /api/sites/:siteId/client-messages/:id/events` | State history, oldest first | `200` |
| `GET /api/sites/:siteId/client-messages/:id/deliveries` | Per-recipient delivery outcomes | `200` |
| `GET /api/sites/:siteId/client-message-templates` | Defaults merged under site overrides | `200` |
| `PUT /api/sites/:siteId/client-message-templates` | Upsert `{ code, locale, subject, body }` | `200` |

`POST .../send` returns the message with its delivery summary and one entry per
recipient, the same shape as `GET .../deliveries`. Reading the summary is not a
second step the caller has to know about. The send body is optional: without it,
the caller sends the approved revision it read; with `version`, a stale
approval screen is refused. `POST .../retry` returns the same shape and takes the
same optional body; a `site_id` in that body must match the path or the request
is `400 VALIDATION_ERROR` before the module runs. `POST .../close-stuck` returns
the same shape after closing the stuck delivery; its optional body is checked
against the path in the same way and no mail is sent.

Errors are the modules' own; the route does not catch or rewrite them. The
handler that already maps `RepositoryError` to `{ error, code }` with its status
is used unchanged.

| Status | Code | When |
|---|---|---|
| `400` | `VALIDATION_ERROR` | A field is invalid, `to` is not a known state, or a body `site_id` disagrees with the path |
| `401` | `AUTH_REQUIRED` | No authenticated session |
| `403` | `FORBIDDEN` | The site role does not allow the action (a viewer writing, an editor approving) |
| `404` | `MESSAGE_NOT_FOUND` | Unknown message, or a message of a site the caller cannot reach |
| `409` | `CLIENT_MESSAGE_LOCKED` | Edit or delete the state freezes |
| `409` | `CLIENT_MESSAGE_TRANSITION` | A transition the lifecycle does not allow, including a stale one |
| `409` | `CLIENT_MESSAGE_NOT_APPROVED` | Send before approval |
| `409` | `CLIENT_MESSAGE_ALREADY_SENT` | A second send of an accepted message |
| `409` | `CLIENT_MESSAGE_DELIVERY_UNKNOWN` | A retry of a delivery whose acceptance could not be proven |
| `409` | `CLIENT_MESSAGE_DELIVERY_CONFLICT` | Another sender holds the claim, or the delivery is not in a state a retry can take |
| `409` | `CLIENT_MESSAGE_DELIVERY_NOT_STUCK` | Recovery was called on a row that is not `sending` beyond the threshold, or an outcome landed first |
| `409` | `MESSAGE_CONFLICT` | An update, a send or a retry names a stale `version` |
| `503` | `MAIL_NOT_CONFIGURED` | The server has no transport configured; the mailer preflight refuses before any claim |

A rejected delivery is not an HTTP error: the send reached the transport and the
outcome was recorded, so the response is `200` with `delivery_state` `rejected`
or `unknown` and the per-recipient code in `last_delivery_error`.


## Interface

The **Comunicazione cliente / Client messages** view (route `#client_messages`,
next to Deviations) is the working screen for the lifecycle. It reads and writes
the records above through the API and adds no rule of its own: the buttons it
shows come from `app/client-messages-ui.mjs`, which mirrors the server's state
machine and role split, so a viewer never sees an action and an editor never
sees **Approve**.

- **List.** Subject, state, recipient count, creation instant and, once the
  message has left, the delivery summary. A row opens the detail.
- **Composer.** Subject, body, message language (`it`/`en`), optional activity
  reference and recipients, one address per line or comma-separated. The helper
  trims, deduplicates by lowercase address and refuses more than 50 with a
  field-level message. A template picker fills subject and body from the site
  template list, defaults included; the text is inserted as written, with
  `{placeholders}` left visible, exactly as the server leaves an unknown
  placeholder visible.
- **Review.** Submit for review, edit, cancel and delete in `draft` and
  `rejected`; approve or reject in `in_review` for the owner only, with the
  rejection note asked in the application's dialog and at least 3 characters;
  rework from `rejected`; delete of a `cancelled` message for the owner only.
  An approved message shows **Send** only while it is still unsent.
- **Delivery.** After a send the detail shows the summary and one outcome per
  recipient (`accepted`, `rejected`, `unknown`). A mixed result is shown as
  *delivered to some recipients only* and never as delivered to all. A rejected
  recipient also shows its reason and attempt count. **Retry** is offered only
  to owner and editor, on an approved message whose delivery is `rejected`; the
  server resends only the rejected addresses and leaves the accepted ones
  untouched. An `unknown` delivery shows no retry button, only a note that a
  person has to decide, because the message may already have arrived. A
  delivery stuck in `sending` beyond fifteen minutes is shown as **Stuck
  sending** in the list and with an explanatory note in the detail; the owner
  sees **Close stuck delivery**, which closes it as `unknown` without resending.
- **History.** The message's own state transitions, with actor, instant and note.
- **Roles and offline.** Every site role reads. Owner and editor compose; the
  owner approves. A viewer sees the list and the detail without controls. The
  screen is online-only: offline it says so and offers no composer, because a
  message write is not queued on the device.

## Declared gaps

- **No automatic retry.** A `rejected` delivery is retried only by an explicit
  call from a person. There is no timer, no background queue and no automatic
  resend; an `unknown` delivery is never retried automatically because a resend
  could duplicate it. A message left in `sending` by an interrupted process is
  visible as stuck after fifteen minutes and can be closed explicitly by the
  site owner as `unknown`; the recovery never resends and leaves `unknown` rows
  out of scope. This is an explicit list-and-close action, not an automatic
  widget or a resend.
- **No Cc header.** The transport accepts one mailbox per message, so a copy is
  delivered as its own message rather than as a header on the direct one. A
  transport that accepts a header list would be a separate change.
- **No bounce handling.** The outcome records what the transport accepted, not
  what a mailbox server did later. A bounce is a separate flow.
- **No module key.** Client communication has no entry in the permission matrix
  yet, and this slice does not invent one because that changes the matrix.
  Authorization is the site role gate: every site role reads, owner and editor
  write and send, and the transitions use the owner/editor split above. A
  dedicated module key is a separate decision.
- **Approval is a role, not a declaration.** The owner approves; there is no
  separate signature, timestamp authority or per-recipient approval. Delivery
  records the transport's acceptance, not a person's confirmation.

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

Delivery lives in `server/client-message-delivery.mjs`, next to the transport
vocabulary it classifies and apart from the lifecycle it reads.

| Function | Purpose |
|---|---|
| `sendClientMessage(db, messageId, { mailer, version }, user)` | Refuse anything not approved, claim once, deliver per recipient, record the outcome |
| `retryClientMessage(db, messageId, { mailer, version }, user)` | Retry only a rejected delivery, resending only the rejected recipients |
| `closeStuckClientMessage(db, messageId, { siteId }, user)` | Site owner closes a delivery stuck in `sending` beyond the threshold as `unknown`, without resending |
| `listClientMessageDeliveries(db, messageId, user)` | The message summary and one delivery record per recipient |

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

A send does not increment the version, because approval already froze the
message. It still accepts an optional `version`: a caller that pins the revision
it reviewed gets `MESSAGE_CONFLICT` (409) when the message was approved again
after a reject-and-rework cycle and the screen no longer matches it.

A retry follows the same rule for the same reason: it changes only the delivery
state, not the reviewed content, so it accepts an optional `version` and does
not increment it.
