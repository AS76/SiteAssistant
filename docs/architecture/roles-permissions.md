# Roles and permissions

Status: implemented in the repository by migration **086** and the role-assignment API/UI. This page describes the new dated-role resolver at commit `c1594a7`; it does not assert that migration 086 has been applied to any particular environment. Environment state must be read from `app.schema_migrations`.

## Scope and coexistence with legacy memberships

The new authorization model is site-scoped. It combines dated role assignments, seeded role templates and per-user permission overrides. It coexists with the original `site_members` model and `member_module_access` switches.

The two models are **not automatically synchronised** and do not currently form one application-wide authorization path:

- the five `/roles` and `/overrides` routes, and their mutation guards, use `site_role_assignments`, `role_templates`, `site_permission_overrides` and `effectivePermissions()`;
- existing module, task, HR and other application routes continue to use `accessible_site_members`, which is based on `site_members`, together with their existing module checks.

Consequently, creating a new role assignment or override does not update a legacy membership, and changing `/api/sites/{id}/members` or `/api/member-access` does not update the new resolver. The templates below describe the new resolver, not proof that the corresponding action is authorised on every existing application endpoint.

## Tables and view

Migration 086 has matched SQLite and PostgreSQL implementations. SQLite stores identifiers and timestamps as text; PostgreSQL uses `UUID` and `TIMESTAMPTZ` for the corresponding fields.

| Object | Purpose and important fields |
| :-- | :-- |
| `site_role_assignments` | One row per role assignment for `(site_id, user_id)`. `role` stores the role key. `valid_from` and nullable `valid_to` define validity; `revoked_at` and `revoked_by` record revocation. `supersedes_id` points to the original assignment after a correction. `reason`, `created_*` and `updated_*` preserve provenance and audit metadata. |
| `site_permission_overrides` | Per-user exceptions in the same site and validity model. `permission` is the flattened permission string; `effect` is `allow` or `deny`. Revocation, supersession, reason and actor fields mirror the assignment table. |
| `role_templates` | Seeded matrix keyed by `(role_key, module, action, perimeter)`. `allowed` is a boolean in PostgreSQL and `0`/`1` in SQLite. A wildcard module is `*`; perimeters include `site`, `assigned`, `organization` and `own`. |
| `effective_site_members` | View over assignment rows that are unrevoked, currently within their validity interval and not superseded. It exposes `assignment_id`, `site_id`, `user_id`, `role`, `valid_from` and `valid_to`. |

Both lifecycle tables check `valid_to >= valid_from` when an end is present, index unrevoked rows by site, user and validity, and index `supersedes_id`. Neither table prevents overlapping roles or duplicate concurrent assignments.

## Role templates

The UI exposes nine standard role keys. `demo_user` is accepted by the assignment API only for compatible sandbox accounts and sites; `editor` and `verifier` remain as compatibility template keys. All twelve keys are admitted by the migration, but `editor` and `verifier` are not accepted by the new `assignRole()` API.

| Role key | Seeded template |
| :-- | :-- |
| `owner` | Site-wide `read`, `write`, `verify`, `delete` and `manage`; `workforce_names:read` at `site`. |
| `site_manager` | The same operational and workforce template as `owner`. HTTP administration is nevertheless owner-only. |
| `supervisor` | `*:read` at `site`; `*:write` and `*:verify` at `assigned`; `workforce_names:read` at `assigned`. |
| `hse` | Site-wide `read`, `write` and `verify`; `workforce_names:read` at `site`. |
| `quality` | Site-wide `read`, `write` and `verify`; `workforce_names:read` at `site`. |
| `pm` | Site-wide `read`, `write`, `verify`, `delete` and `manage`; the `workforce_names:read` row is present with `allowed = false`. |
| `contractor_admin` | `*:read` at `site`; `*:write` and `workforce_names:read` at `organization`. |
| `worker` | `*:read` at `assigned`; `*:write` at `own`. |
| `viewer` | `*:read` at `site`. |

## Resolver semantics

`effectivePermissions(db, siteId, user, asOf)` returns a sorted array of permission strings. Its default reference time is the current application time.

1. It selects all assignments for the exact site and user whose `valid_from <= asOf`, whose `valid_to` is null or `>= asOf`, which are not revoked and which have no superseding assignment.
2. It joins those assignments to template rows with `allowed = true` and adds the resulting permissions to a `Set`. Multiple active roles are therefore **cumulative**: there is no highest-role precedence rule.
3. It flattens template rows as follows:
   - `module = '*'` contributes the generic `action`, such as `read`, `write`, `verify`, `delete` or `manage`;
   - a named module contributes the module name, such as `workforce_names`; its `action` is not part of the flattened string.
4. It selects overrides for the same site, user and reference time with the same revocation and supersession conditions. Results are ordered by `effect`, so `allow` rows are applied before `deny` rows. Allows add the flattened permission; denies delete it. **Deny wins** over role grants and competing allows regardless of insertion order.
5. It returns the deduplicated permissions in lexical order.

The resolver returns permission strings only. Although templates store `site`, `assigned`, `organization` and `own` perimeters, this function does not evaluate those perimeters against individual records. They remain available in the role-template API response for the calling authorization layer; they must not be mistaken for record-level filtering performed by `effectivePermissions()` itself.

### Dates and validity

Input accepts `YYYY-MM-DD` or an ISO date-time with `Z` or an explicit offset. A date-only value is normalised to midnight UTC (`YYYY-MM-DDT00:00:00.000Z`). Both boundaries are inclusive. In particular, date-only `valid_to` denotes the start of that UTC date, not the end of the whole local day.

Omitted `valid_from` defaults to now on creation. Omitted or empty `valid_to` means no expiry. An end earlier than the start is rejected; equality is allowed. Future and expired assignments do not contribute permissions.

### Revocation and correction

Revocation updates the existing assignment with `revoked_at`, `revoked_by`, the supplied or previous reason and update audit fields. It never deletes the row. Revocation is immediate and is not relative to `asOf`: once revoked, an assignment contributes no permissions even to a later resolver call using a historical reference time.

Correcting an assignment leaves the original unchanged and inserts a new row with `supersedes_id` set to the original ID. Omitted role and validity fields inherit the original values; an empty-string `valid_to` clears the expiry. The target user cannot be changed. Superseded rows are excluded even when resolving a historical time.

The override table has equivalent revocation/supersession fields, but this slice exposes only override creation: there is no override list, correction or revocation HTTP route.

### HTTP override flattening

`POST /api/sites/{id}/overrides` accepts `module`, `action` and boolean `allowed`. The HTTP adapter maps these fields to storage as follows:

| API input | Stored `permission` | Stored `effect` |
| :-- | :-- | :-- |
| `module = '*'` | `action` | `allow` when `allowed = true`, otherwise `deny` |
| Any named `module` | `module` | `allow` when `allowed = true`, otherwise `deny` |

For a named module, `action` is retained in the HTTP response but does not change resolver storage. The override response exposes `module`, `action` and `allowed`, not the internal `permission` and `effect` fields.

## Administrative and operational authority

Assignment records are **shadow-only** in the current increment. They are stored, audited and compared, but they do not grant or remove access: every route still authorizes through the legacy site membership (`site_members`, exposed as `accessible_site_members`).

Consequences an administrator must know:

- role assignment, revocation, correction and override creation are authorized by the **legacy owner role**, not by an active assignment and not by `effectivePermissions()`;
- revoking a dated assignment does **not** remove administrative access until the authorization engine card replaces the legacy check;
- a deny override on `read` or `manage` has no operational effect yet; it is recorded and visible in the shadow comparison only;
- `GET /api/sites/{id}/roles` accepts the roles listed in the route guard, but because the guard resolves legacy membership, in practice only a legacy `owner` passes today: the specialist `site_manager` key is not a legacy role;
- the browser panel is shown only to a user whose legacy application role is `owner`, and requires an online connection.

Every successful assignment, correction, revocation or override mutation appends a `site` audit event in the same transaction. The `changes.authorization` object carries the new state and, for revocation, before/after state. Each authorization decision also computes the assignment-based decision and records an aggregated shadow divergence event (`authorization.shadow_divergence`) with site, module, action, legacy and shadow outcomes and role counts — no names, no payloads.

Enforcement of assignments, perimeters and deny overrides is delivered by the dependent cards of the authorization engine, module by module. Until then, legacy membership is the only authority.

## Verification kinds and role evidence

Verification policy distinguishes three kinds:

1. **Self-verification (`self`)** — the same person checks their own declaration where the process permits it. This is not independent verification.
2. **Verification by a different person** — the reviewer account differs from the executor or submitter account. Existing task review rules implement this minimum separation. A different account alone proves no further organisational independence.
3. **Formally independent verification** — the reviewer is not only a different person but also satisfies the independence demanded by the applicable rule or procedure. Assigning `hse`, `quality`, `site_manager`, `owner` or another role does not itself prove that independence.

Migration 086 does not add a `verification_kind` column or a workflow that derives formal independence. Its template action is the generic `verify`; existing modules retain their own verification logic. Formal independence remains a process-specific requirement with its own evidence and must not be inferred from the role template.

## PM aggregate access and named workforce data

The `pm` template deliberately contains `workforce_names:read` with `allowed = false`. Consequently, a default PM assignment does not produce the flattened `workforce_names` permission. An explicit active `allow` override for that user, site and permission adds it; an active deny takes precedence over that allow.

The intended default level is therefore aggregate personnel information, with named individuals and individual hours requiring explicit scoped authorisation. Migration 086 does not introduce a separate aggregate permission or rewrite existing HR endpoints: their actual access still follows legacy membership and module checks (`bookings` for the aggregate summary and `workforce_names` for named records). A new PM override alone does not update those legacy switches.

## Migration from `site_members`

Migration 086 performs a one-time backfill, one new assignment per existing membership:

| `site_members` | `site_role_assignments` |
| :-- | :-- |
| `site_id` | `site_id` |
| `user_id` | `user_id` |
| `role` | `role` |

Each backfilled row receives a new UUID, `valid_from = '1970-01-01T00:00:00.000Z'`, no expiry, revocation or supersession, and `reason = 'Backfilled from site_members'`. Creation/update timestamps are set by the migration and their actor IDs are null. Existing compatibility roles such as `editor`, `verifier` and `demo_user` are preserved.

The backfill is not a continuing bridge. New legacy memberships, invitations, site creation and membership edits keep writing `site_members`; new role assignments write only `site_role_assignments`. Any future unification must therefore provide an explicit migration and synchronisation strategy rather than assuming the two tables already mirror each other.
