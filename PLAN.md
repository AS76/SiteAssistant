# Retention mechanisms — plan

Card: `b0faecad` (Retention — meccanismi che applicano i periodi dichiarati)
Baseline: `main` at `6abe52b` (+ one local test commit `672c0f3`).

## 1. Where the data lives

| Data | Table | Timestamp used by retention | Declared period |
| --- | --- | --- | --- |
| Sessions | `sessions` | `revoked_at`, else `expires_at` | 30 days after expiry/revocation |
| Authentication events | `auth_events` | `created_at` | 90 days |
| Legacy self-service signup rows (closed by default) | `signup_requests` | `decided_at` for concluded rows; `requested_at` for pending rows | 30 days after conclusion (7 days for pending) |
| Invitations | `invitations` | `expires_at` | 30 days after expiry; only rows never used and never revoked |
| Accounts | `users` | successful `login.success` event, else `created_at`; `disabled_at` for deactivation | disable demo accounts after 30 days of inactivity; definitive deletion only on request, after deactivation |

`auth_events` is append-only: migration `035_webauthn.sql` installs a trigger that raises on
any `DELETE` (and on `UPDATE`, and on `TRUNCATE` in PostgreSQL). Migration `109_auth_events_retention.sql`
is the single, narrow exception.

## 2. Existing scheduler (nothing new)

The repository has no in-process scheduler and this change does not add one. The scheduled
runner already used by operations is the `demo-dataset-reset` automation (04:00 UTC, documented
in `docs/roadmap.md` and `docs/demo-seed-reconciliation.md`), which invokes repository commands
from the host. The retention job is therefore a command with the same code path used by tests
and by an operator:

```sh
node scripts/retention-cleanup.mjs --dry-run          # default, writes nothing
node scripts/retention-cleanup.mjs --apply --confirm  # one run, logs every step
```

The automation can append that command after its existing steps. No cron expression, timer unit
or scheduler library is added to the repository, so there is exactly one operational clock.

## 3. Controlled exception to the append-only rule

Migration 109 does not remove the trigger. It replaces the unconditional `DELETE` refusal with a
window that only permits **age-based** deletion:

1. `auth_events_retention_window` has at most one row (`id = 1`) with a `cutoff_at`.
2. The delete trigger refuses every row whose `created_at` is **not strictly older** than
   `cutoff_at`, and refuses every delete when no window row exists.
3. The trigger also refuses a `cutoff_at` newer than **30 days ago**, even if a window row was
   written by hand. The 30-day floor is a hard lower bound below the configurable 90-day policy.
4. `pruneAuthEvents()` opens the window inside the same transaction, deletes only rows older
   than the cutoff **and not linked to an open investigation**, then removes the window row.
   PostgreSQL additionally exposes `purge_auth_events_before(timestamptz)`; SQLite exposes the
   same behaviour through the JavaScript function.

What remains impossible:

- deleting a single recent event by id, or any event newer than the window;
- deleting an event while an `auth_event_investigations` row is open for it;
- deleting anything with a plain `DELETE` outside `pruneAuthEvents()`;
- `UPDATE` and `TRUNCATE` remain forbidden.

## 4. Job steps and declared thresholds

Every step is counted before it runs. A step whose planned count exceeds its declared limit is
skipped, logged as `threshold-exceeded`, and the command exits with code 2. Nothing is deleted
for that step.

| Step | Function | Default limit (env) |
| --- | --- | --- |
| expired sessions | `DELETE FROM sessions ...` | 10 000 (`RETENTION_MAX_SESSIONS`) |
| expired WebAuthn challenges | `DELETE FROM webauthn_challenges ...` | 10 000 (`RETENTION_MAX_EXPIRED_WEBAUTHN_CHALLENGES`) |
| auth events | `pruneAuthEvents()` | 100 000 (`RETENTION_MAX_AUTH_EVENTS`) |
| concluded signup rows | `DELETE FROM signup_requests ...` | 5 000 (`RETENTION_MAX_SIGNUP_REQUESTS`) |
| pending signup rows | `DELETE FROM signup_requests ...` | 5 000 (`RETENTION_MAX_SIGNUP_REQUESTS`) |
| expired invitations | `DELETE FROM invitations ...` | 5 000 (`RETENTION_MAX_INVITATIONS`) |
| inactive demo accounts | `UPDATE users SET disabled_at ...` | 100 (`RETENTION_MAX_ACCOUNT_DISABLES`) |

Dry-run returns the same plan and per-step objects with `applied: false`; it performs no writes.

## 5. Definitive account deletion

`deleteDeactivatedAccount(db, userId, { now, apply })`:

1. refuses a missing account or an account that is not disabled;
2. discovers every foreign key that points at `users(id)` from the live schema, not from a
   hand-written list, and counts rows for the account;
3. classifies only account-owned state as removable (`sessions`, `webauthn_*`,
   `password_resets`, own `user_permissions`, `dashboard_layouts`, `view_settings`,
   `site_members`, `member_module_access`);
4. refuses, with a per-table list, if any other table still names the account — this includes
   tasks (including `verifier_id`), diary entries, audit actor columns and every other piece of
   user work;
5. refuses if the account has `auth_events` newer than the 90-day cutoff, or any event held by
   an open investigation; old, unheld auth events are pruned in the same transaction;
6. deletes in one transaction, or refuses without writing anything.

The command `scripts/retention-account-delete.mjs` is dry-run by default and requires
`--apply --confirm <email>`.

## 6. Tests

Added to `tests/retention.test.mjs` (already registered in `tests/index.js`):

- pruning leaves rows younger than the cutoff untouched;
- pruning leaves rows linked to an open investigation untouched, and prunes them after closure;
- a direct `DELETE` of an old row still raises `append-only`;
- dry-run writes nothing;
- the job is idempotent (second run: zero work, no writes);
- every step count is logged, and a step above its declared threshold is skipped;
- account with user work (a task where the user is the verifier) is refused, and the work remains;
- account with only account-owned state and old auth events is deleted coherently.

Existing retention tests are updated for the 30-day invitation window and the now-active auth-event
pruning.
