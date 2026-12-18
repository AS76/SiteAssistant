# Passkey backend API

This backend requires `WEBAUTHN_RP_ID` and `WEBAUTHN_ORIGIN`. The additive
035 SQL files are migration definitions, not evidence of an activated service.

`POST /api/auth/webauthn/register/options` requires a real session and an empty
JSON object. `POST /api/auth/webauthn/login/options` is public and accepts either
`{ "email": "user@example.invalid" }` or `{ "discoverable": true }`.
Both return browser options plus a server-generated `challenge_id`.

Enrolling an authenticator and removing an existing one require fresh proof of
the account holder: the authenticated session must carry a `reauthenticated_at`
set by `POST /api/auth/reauthenticate` within the last five minutes — a policy
value, not a legal claim — and must still be unrevoked and unexpired. Without it
both actions answer 403 `REAUTHENTICATION_REQUIRED` and create no challenge and
no credential. The window is re-checked inside the registration write
transaction. Reading credentials, renaming one, and normal passkey login are
unchanged and need no recent reauthentication. A password change through
`POST /api/auth/password` also rotates the session bearer and records the change
instant as `reauthenticated_at`, so that fresh proof satisfies this window. A
successful `POST /api/auth/reauthenticate` itself rotates the bearer of the
current session too: it keeps the same session id and expiry, records the
instant and returns `{ reauthenticated_at }`, while the route sets the new
bearer in the usual `HttpOnly` cookie, so the cookie used for the confirmation
stops working immediately. The 12-hour idle timeout and the removal of even the
last passkey after this fresh password proof, when a usable password fallback
remains, are implemented and documented in `docs/architecture.md`. The
own-session list and remote revocation of other sessions are implemented
separately and documented in
`docs/architecture.md`; they do not require fresh passkey reauthentication.
The PWA asks for the current
password in the passkey panel when the server refuses and retries the same
action once.

The client must retain `challenge_id` separately from the browser options.
The browser credential response does **not** contain this identifier. Send the
serialized browser response to the corresponding `/register/verify` or
`/login/verify` endpoint in this explicit JSON envelope:

```json
{ "challenge_id": "returned challenge UUID", "response": { "id": "credential ID", "response": {} } }
```

The abbreviated response above illustrates the envelope only; the real response
must include all fields required by the WebAuthn verifier. Missing identifiers
return 400. Challenges expire after five minutes and are consumed before
cryptographic verification; expired, replayed, or failed verification returns 401.
A registration challenge is bound to the session that requested it: the stored
hash carries a `session:<session-id>:` prefix, so the same account in another
session cannot consume it and the attempt burns the challenge. Registration
verification requires the same real user session. Login verification
is public and sets a session cookie only after successful verification. All
routes use the API rate limiter; login options and verification also use the
login attempt limiter before invoking the passkey backend.

`GET /api/auth/credentials` returns the current user's credential metadata, with
`transports` as a JSON array and no public key. `PATCH /api/auth/credentials/:id`
accepts `{ "name": "My passkey" }`; `DELETE` requires the fresh proof described
above and revokes sessions associated with a successfully removed credential.
Every credential, including the last, can be removed while the user retains a
usable `scrypt` password hash: password sign-in and passkey re-enrollment remain
available. If no usable password fallback remains because the stored state is
corrupt or uses an unsupported algorithm, removing the last credential answers
409 `LAST_CREDENTIAL`.

`auth_events` is append-only, including across account deletion. Its nullable
`user_id` deliberately has no foreign key: anonymous failures use NULL, and
historical user identifiers survive account deletion without mutating events.
Public keys are stored as binary BLOB/BYTEA; transports are stored as serialized
JSON text and decoded at the API and verifier boundaries.
