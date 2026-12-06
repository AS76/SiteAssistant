# Client message attachments

A client message can carry **one document**. The document is part of the
message, not a separate collection: it is uploaded while the message is being
written and it is frozen with the message once the review starts. This slice
extends the existing `attachments` infrastructure; there is no second
attachment table, no new storage provider and no new credential.

## The model

| Field | Meaning |
|---|---|
| `attachments.entity_type` | `client_message`, added to the existing check in migration 102 |
| `attachments.entity_id` | The `client_messages.id` the document belongs to |
| `attachments.site_id` | The message's site; every read and write is scoped by it |
| `filename`, `mime`, `size`, `content_sha256`, `storage_locator` | As for every other attachment |

`created_at` and `uploaded_by` already exist in `attachments` and need no new
column. A partial unique index, `attachments_client_message_entity`, enforces
one row per `(site_id, entity_id)` for `client_message`, so a second document
cannot exist even through a writer that bypassed the module.

## One document, replaced explicitly

A message has "a document", not "attachments". Uploading a second file while
the message still accepts writes **replaces** the first: the old metadata row
is deleted and the new one inserted in the same transaction, and the old object
is removed from storage after the transaction commits. The response is always
the new document.

Replacement was chosen over a `409`: the product model is one document, so a
re-upload is a correction, not a conflict. The database index above is the
backstop, not the primary rule.

Uploading, replacing or removing the document advances the message's
`version` in the same transaction, and an upload response carries the new value
as `message_version`. The document is part of what a reviewer approves, so a
submit that pinned the previous version is refused instead of freezing a
document its author never saw.

## When a document may change

A message moves through `draft`, `in_review`, `approved`, `rejected` and
`cancelled` (see [Client communication](client-communication.md)). A document
may be uploaded, replaced or deleted only while the message is `draft` or
`rejected`. On `in_review`, `approved` or `cancelled` the write is refused with
`409 CLIENT_MESSAGE_LOCKED`, the same code the message's own edit and delete
use. An approved message is evidence: its document is part of what was
approved.

Reading is different. The document of an `in_review`, `approved` or `cancelled`
message remains downloadable to everyone who can read the message; the state
locks the write, not the evidence.

## Types and limits

The limit is **10 MiB per document** (the internal attachment limit is 15 MiB).
The declared `content_type` and the filename extension must both be allowed and
must agree; a mismatch is refused with `415 UNSUPPORTED_MEDIA_TYPE`.

| Declared MIME | Extensions |
|---|---|
| `application/pdf` | `pdf` |
| `image/png` | `png` |
| `image/jpeg` | `jpg`, `jpeg` |
| `image/gif` | `gif` |
| `image/webp` | `webp` |
| `image/tiff` | `tif`, `tiff` |
| `image/bmp` | `bmp` |
| `text/plain` | `txt`, `log`, `md`, `text` |
| `text/csv` | `csv` |
| `text/tab-separated-values` | `tsv` |
| `application/msword` | `doc` |
| `application/vnd.openxmlformats-officedocument.wordprocessingml.document` | `docx` |
| `application/vnd.ms-excel` | `xls` |
| `application/vnd.openxmlformats-officedocument.spreadsheetml.sheet` | `xlsx` |
| `application/vnd.ms-powerpoint` | `ppt` |
| `application/vnd.openxmlformats-officedocument.presentationml.presentation` | `pptx` |
| `application/vnd.oasis.opendocument.text` | `odt` |
| `application/vnd.oasis.opendocument.spreadsheet` | `ods` |
| `application/vnd.oasis.opendocument.presentation` | `odp` |
| `application/rtf` | `rtf` |

Executables, scripts, compressed archives (zip, 7z, rar, tar, gzip) and SVG are
not on the list. SVG is excluded even though it is an image: it can carry
script, and a document sent to a client must not be a script container. A file
with no extension cannot match a declared type and is refused.

The existing filename rule applies unchanged: the name must be well formed, at
most 255 bytes, and must not contain control characters, `/`, `\`, `.` or `..`.
A name that fails it is a `400 VALIDATION_ERROR` before any byte is stored.

## Who can upload, download and delete

Client messages have no module key of their own; they are gated by the site
role, exactly like the message routes. The attachment follows the same gate:

| Action | Site roles | Notes |
|---|---|---|
| Upload, replace, delete | `owner`, `editor` | `demo_user` is not admitted, because the message itself does not admit it |
| Download, list | every site role that can read the message | `owner`, `editor`, `verifier`, `viewer`, `demo_user` where the site uses it |

A message of another site is a `404` on upload and download, never a `403` that
confirms the record exists elsewhere: the message routes answer
`MESSAGE_NOT_FOUND`, the generic attachment routes `ATTACHMENT_NOT_FOUND`. A
site member whose role cannot write gets `403 FORBIDDEN`.

## HTTP

The site is the one in the path, and the message must belong to it. The request
body never chooses the site or the message.

| Method and path | Body | Result |
|---|---|---|
| `POST /api/sites/:siteId/client-messages/:messageId/attachment` | `{ filename, content_type, data_base64 }` | `201` with the attachment metadata |
| `GET /api/sites/:siteId/client-messages/:messageId/attachment` | — | `200` stream with `Content-Type` and `Content-Disposition` |
| `DELETE /api/sites/:siteId/client-messages/:messageId/attachment` | — | `204` |

The upload follows the repo's existing attachment contract: JSON with
`data_base64`, not multipart. The generic `/api/attachments` routes also accept
`entity_type: "client_message"` with `entity_id` set to the message id, because
the type maps were extended; the nested route is the site-scoped form and the
one the interface will call.

A body `site_id` that disagrees with the path is `400 VALIDATION_ERROR` on the
nested route; the path is authoritative.

## Deleting the message

Deleting a `draft` (or `rejected`, or `cancelled`) message deletes its
attachment row **in the same transaction** and removes the stored object after
the commit. A rollback therefore never leaves a message whose document is gone,
and a successful delete never leaves an attachment pointing at a missing
message. Deleting an approved or in-review message was already refused by the
message lifecycle, so its document cannot be deleted by that path either.

## Audit

An upload writes a `create` event and a download writes a `read` event in the
existing `audit_events` table, both with `entity_type = "client_message"` and
`entity_id` set to the message id. The event's changes carry the attachment id
and filename. The `client_message` entity type was already admitted by the
audit check (migration 099), so no new audit type is introduced.

## What is not here

There is no interface in this slice: the endpoints are usable by the API and
the client-message screen will call them in a later shard. The document is not
embedded in the delivered email; delivery remains the existing message slice.
