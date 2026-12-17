import { randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { closeDb, openDb } from '../server/db.mjs';
import { withAuthMutation } from '../server/auth-mutation-lock.mjs';
import { RepositoryError } from '../server/repository.mjs';
import { PgStorage, SqliteStorage } from '../server/storage/index.mjs';
import { S3Storage } from '../server/s3.mjs';

// Authentication events are append-only. This procedure never touches them:
// the 90-day baseline is enforced by the separate privileged retention job.
export const AUTH_EVENTS_WINDOW_DAYS = 90;

// Rows that exist only to let the account work: they are deleted even when no
// business record exists, and they never require --force-with-work.
const ACCOUNT_COLUMNS = new Map([
  ['sessions', ['user_id']],
  ['webauthn_credentials', ['user_id']],
  ['webauthn_challenges', ['user_id']],
  ['password_resets', ['user_id']],
  ['user_permissions', ['user_id']],
  ['site_members', ['user_id']],
  ['member_module_access', ['user_id']],
  ['view_settings', ['owner_id']],
  ['dashboard_layouts', ['owner_id']],
  ['site_role_assignments', ['user_id']],
  ['site_permission_overrides', ['user_id']],
  ['registry_account_links', ['account_id']],
  ['invitations', ['created_by']],
]);

// These nullable columns are coupled to other columns by a CHECK constraint:
// clearing only the user reference would leave an invalid row. They are handled
// as work rows (deleted whole) instead of being anonymised in place.
const COUPLED_ATTRIBUTIONS = new Map([
  ['attachment_locations.ended_by', { constraint: 'attachment_locations_end_check' }],
  ['wbs_place_links.ended_by', { constraint: 'wbs_place_links_end_check' }],
  ['handover_execution_links.revoked_by_id', { constraint: 'handover_execution_links_revocation_check' }],
]);

// Append-only rows that also carry a coupled attribution cannot be anonymised
// and cannot be deleted. The plan reports them as integrity blockers.
const BLOCKING_ATTRIBUTIONS = new Map([
  ['deviation_events.actor_id', { constraint: 'deviation_events_actor_source_check' }],
  ['diary_entry_versions.author_id', { constraint: 'diary_entry_versions_history' }],
  ['registry_history.actor_id', { constraint: 'registry_history_append_only' }],
  ['registry_authority_snapshots.actor_id', { constraint: 'registry_authority_snapshots_history' }],
  ['reconciliation_batches.decided_by', { constraint: 'reconciliation_batches_decision_history' }],
  ['reconciliation_adoptions.changed_by', { constraint: 'reconciliation_adoptions_activation' }],
  ['asset_positions.created_by', { constraint: 'asset_positions_history' }],
  ['attachment_locations.linked_by', { constraint: 'attachment_locations_history' }],
  ['wbs_place_links.created_by', { constraint: 'wbs_place_links_history' }],
  ['inspection_findings.raised_by_id', { constraint: 'inspection_findings_history' }],
  ['progress_declarations.declared_by', { constraint: 'progress_declarations_history' }],
  ['registry_people.created_by', { constraint: 'registry_people_shared_record' }],
  ['registry_companies.created_by', { constraint: 'registry_companies_shared_record' }],
  ['registry_teams.created_by', { constraint: 'registry_teams_shared_record' }],
  ['registry_affiliations.created_by', { constraint: 'registry_affiliations_shared_record' }],
  ['registry_team_memberships.created_by', { constraint: 'registry_team_memberships_shared_record' }],
  ['registry_account_links.created_by', { constraint: 'registry_account_links_shared_record' }],
  ['registry_authority_roles.created_by', { constraint: 'registry_authority_roles_shared_record' }],
  ['registry_authority_delegations.created_by', { constraint: 'registry_authority_delegations_shared_record' }],
  ['registry_company_roles.created_by', { constraint: 'registry_company_roles_shared_record' }],
]);

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const quote = identifier => `"${String(identifier).replaceAll('"', '""')}"`;

export function parseErasureArgs(argv = []) {
  const options = { target: null, retryObjects: null, json: false, apply: false, forceWithWork: false, dryRun: false, mode: 'erase' };
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index];
    if (arg === '--json') options.json = true;
    else if (arg === '--apply') options.apply = true;
    else if (arg === '--dry-run') options.dryRun = true;
    else if (arg === '--force-with-work') options.forceWithWork = true;
    else if (arg === '--mode') {
      const value = argv[++index];
      if (!value || value.startsWith('-')) throw new RepositoryError(400, '--mode requires erase or tombstone.', 'INVALID_COMMAND');
      if (!['erase', 'tombstone'].includes(value)) throw new RepositoryError(400, '--mode accepts erase or tombstone.', 'INVALID_COMMAND');
      if (options.mode !== 'erase') throw new RepositoryError(400, '--mode can be supplied once.', 'INVALID_COMMAND');
      options.mode = value;
    }
    else if (arg === '--retry-objects') {
      const value = argv[++index];
      if (!value || value.startsWith('-')) throw new RepositoryError(400, '--retry-objects requires an event id.', 'INVALID_COMMAND');
      options.retryObjects = value;
    }
    else if (arg.startsWith('-')) throw new RepositoryError(400, 'Unknown erasure option.', 'INVALID_COMMAND');
    else if (options.target !== null) throw new RepositoryError(400, 'Supply one email or user id.', 'INVALID_COMMAND');
    else options.target = arg;
  }
  if (options.retryObjects) {
    if (options.target || options.apply || options.dryRun || options.forceWithWork) {
      throw new RepositoryError(400, '--retry-objects cannot be combined with a target or an apply plan.', 'INVALID_COMMAND');
    }
    if (options.mode !== 'erase') throw new RepositoryError(400, '--retry-objects cannot be combined with --mode tombstone.', 'INVALID_COMMAND');
    return options;
  }
  if (!options.target) throw new RepositoryError(400,
    'Usage: erasure-request.mjs <email|user-id> [--mode <erase|tombstone>] [--dry-run] [--apply] [--json] [--force-with-work] | --retry-objects <event-id>',
    'INVALID_COMMAND');
  if (options.apply && options.dryRun) throw new RepositoryError(400, '--apply and --dry-run cannot be combined.', 'INVALID_COMMAND');
  if (options.forceWithWork && !options.apply) throw new RepositoryError(400, '--force-with-work requires --apply.', 'INVALID_COMMAND');
  if (options.mode === 'tombstone' && options.forceWithWork) {
    throw new RepositoryError(400, '--mode tombstone cannot be combined with --force-with-work.', 'INVALID_COMMAND');
  }
  return options;
}

function dialectOf(db) {
  if (db instanceof PgStorage) return 'pg';
  if (db instanceof SqliteStorage) return 'sqlite';
  throw new RepositoryError(400, 'Erasure requires a supported database driver.', 'ERASURE_DRIVER');
}

// ---------------------------------------------------------------------------
// Tombstone mode (--mode tombstone)
//
// An erasure for accounts whose work is append-only business history: the
// account is never deleted, so every work row, attachment, audit_events.actor
// and auth_events.user_id keeps the user UUID as attribution. What changes is
// only the account identity and its access state:
//
//   * users.email becomes the deterministic, per-account pseudonym
//     `erased-<uuid>@erased.invalid` (the internal user UUID, lower-case);
//   * users.name becomes the fixed marker below, because users.name is NOT
//     NULL in the current schema (001–048, unchanged). This limitation is
//     documented, not hidden: no migration is added just to allow a NULL name;
//   * password_hash / password_algo are replaced by values that can never
//     authenticate (the login and reauthentication checks require
//     password_algo = 'scrypt'); disabled_at is set;
//   * every access-only row is removed: sessions, webauthn credentials and
//     challenges, password resets, user_permissions, member_module_access,
//     site_members, view_settings, dashboard_layouts, site_role_assignments
//     and site_permission_overrides where the account is the subject,
//     registry_account_links where the account is the subject (revoked first,
//     then deleted when no append-only row references them), invitations
//     created by the account or addressed to the old email, and signup
//     requests addressed to the old email;
//   * exactly one `account.pseudonymised` auth event is recorded with bounded
//     counts only (no email, name, tokens, hashes, IP or user-agent);
//   * a repeated run on an already-tombstoned account reports changed:false
//     and records no duplicate event.
//
// Refusals match the account lifecycle command (admin.mjs): the last enabled
// owner of any site is refused with LAST_OWNER and the site codes (ownership
// is never transferred automatically), and demo_sandbox accounts are refused
// with DEMO_ACCOUNT. No S3 object, backup or business record is ever touched.
// ---------------------------------------------------------------------------

export const TOMBSTONE_NAME = 'Erased account';

export function pseudonymisedEmail(userId) {
  return `erased-${String(userId).toLowerCase()}@erased.invalid`;
}

const TOMBSTONE_RETENTION_NOTE =
  'Authentication events are append-only and tombstone mode does not touch them: the rows keep the user UUID, which after pseudonymisation is no longer tied to an identifier or a credential. The 90-day window is unchanged; older events are removed only by the separate privileged retention procedure.';

// The site where the target is the only enabled owner left: mirror of the
// account-lifecycle guard (admin.mjs) so both commands refuse consistently.
const lastOwnerSitesSql = `SELECT s.code FROM site_members m
  JOIN sites s ON s.id = m.site_id
  WHERE m.user_id = ? AND m.role = 'owner' AND NOT EXISTS (
    SELECT 1 FROM site_members o JOIN users ou ON ou.id = o.user_id
    WHERE o.site_id = m.site_id AND o.role = 'owner' AND o.user_id <> m.user_id
      AND ou.disabled_at IS NULL AND ou.restricted_at IS NULL)`;

export async function planTombstone(executor, target, {
  now = new Date(), authEventsDays = AUTH_EVENTS_WINDOW_DAYS, dialect,
} = {}) {
  const userId = await resolveUser(executor, target);
  const account = await executor.get('SELECT email, disabled_at, demo_sandbox FROM users WHERE id = ?', userId);
  const schema = await readSchema(executor, dialect ?? dialectOf(executor));
  // Read-only: the same grouping the erase plan uses, keeping only the
  // account-only rows that exist to let the account work.
  const planned = await planGroups(executor, userId, schema);
  const accountRows = planned.filter(entry => entry.accountDeleted > 0)
    .map(entry => ({ table: entry.table, rows: entry.accountDeleted }));
  const invitationRecipients = Number((await executor.get(
    'SELECT COUNT(*) AS n FROM invitations WHERE lower(email) = ? AND created_by <> ?',
    account.email.toLowerCase(), userId)).n);
  const signupRequests = Number((await executor.get(
    'SELECT COUNT(*) AS n FROM signup_requests WHERE lower(email) = ?', account.email.toLowerCase())).n);
  if (invitationRecipients > 0) accountRows.push({ table: 'invitations (recipient email)', rows: invitationRecipients });
  if (signupRequests > 0) accountRows.push({ table: 'signup_requests (recipient email)', rows: signupRequests });
  const lastOwnerSites = (await executor.all(lastOwnerSitesSql, userId)).map(row => row.code).sort();
  const cutoff = new Date(now.getTime() - authEventsDays * 86_400_000).toISOString();
  const authEvents = Number((await executor.get('SELECT COUNT(*) AS n FROM auth_events WHERE user_id = ?', userId)).n);
  const authEventsWithinWindow = Number((await executor.get('SELECT COUNT(*) AS n FROM auth_events WHERE user_id = ? AND created_at >= ?',
    userId, cutoff)).n);
  return {
    dryRun: true,
    applied: false,
    mode: 'tombstone',
    userId,
    alreadyTombstoned: Boolean(account.disabled_at) && account.email === pseudonymisedEmail(userId),
    demoSandbox: Boolean(account.demo_sandbox),
    lastOwnerSites,
    pseudonymise: { table: 'users', rows: 1 },
    account: accountRows,
    invitationRecipients,
    signupRequests,
    retained: {
      authEvents,
      authEventsWithinWindow,
      authEventsWindowDays: authEventsDays,
      note: TOMBSTONE_RETENTION_NOTE,
    },
  };
}

export async function applyTombstone(db, target, {
  now = new Date(), authEventsDays = AUTH_EVENTS_WINDOW_DAYS, dialect: providedDialect,
} = {}) {
  const dialect = providedDialect ?? dialectOf(db);
  const userId = await resolveUser(db, target);
  const state = await withAuthMutation(db, async tx => {
    const at = new Date(now).toISOString();
    // Serialize on the target row, including when it disappeared meanwhile.
    const user = await tx.get('UPDATE users SET id = id WHERE id = ? RETURNING id, email, demo_sandbox, disabled_at', userId);
    if (!user) throw new RepositoryError(404, 'User not found.', 'ERASURE_USER_NOT_FOUND');
    if (user.demo_sandbox) {
      throw new RepositoryError(403, 'Demo accounts are managed by the demo retention policy, not by this command.', 'DEMO_ACCOUNT');
    }
    const strandedSites = () => tx.all(lastOwnerSitesSql, user.id);
    const refuseLastOwner = async () => {
      const stranded = await strandedSites();
      if (stranded.length === 0) return;
      const sites = stranded.map(row => row.code).sort();
      const error = new RepositoryError(409,
        `Tombstone refused: the site would be left without an enabled owner (${sites.join(', ')}). Transfer ownership first.`,
      'LAST_OWNER');
      error.details = { sites };
      throw error;
    };
    // Fast-path refusal, then the same site-row lock protocol as account
    // deactivation so two concurrent tombstones of the two enabled owners of
    // one site cannot both pass the guard.
    await refuseLastOwner();
    const ownerSites = await tx.all(`SELECT s.id FROM site_members m
      JOIN sites s ON s.id = m.site_id
      WHERE m.user_id = ? AND m.role = 'owner' ORDER BY s.id`, user.id);
    for (const site of ownerSites) {
      await tx.run('UPDATE sites SET id = id WHERE id = ?', site.id);
    }
    await refuseLastOwner();
    const alreadyTombstoned = Boolean(user.disabled_at) && user.email === pseudonymisedEmail(user.id);
    // Role/override corrections reference the row they supersede (same user):
    // detach the chain links first so the subject rows can be deleted without
    // tripping the foreign key on either engine.
    await tx.run('UPDATE site_role_assignments SET supersedes_id = NULL WHERE user_id = ? AND supersedes_id IS NOT NULL', user.id);
    await tx.run('UPDATE site_permission_overrides SET supersedes_id = NULL WHERE user_id = ? AND supersedes_id IS NOT NULL', user.id);
    const cleared = {};
    for (const [table, column] of [
      ['sessions', 'user_id'],
      ['webauthn_credentials', 'user_id'],
      ['webauthn_challenges', 'user_id'],
      ['password_resets', 'user_id'],
      ['user_permissions', 'user_id'],
      ['member_module_access', 'user_id'],
      ['site_members', 'user_id'],
      ['view_settings', 'owner_id'],
      ['dashboard_layouts', 'owner_id'],
      ['site_role_assignments', 'user_id'],
      ['site_permission_overrides', 'user_id'],
    ]) {
      cleared[table] = Number((await tx.run(`DELETE FROM ${quote(table)} WHERE ${quote(column)} = ?`, user.id)).rowCount || 0);
    }
    cleared.invitations = Number((await tx.run(
      'DELETE FROM invitations WHERE created_by = ? OR lower(email) = ?', user.id, user.email.toLowerCase())).rowCount || 0);
    cleared.signup_requests = Number((await tx.run(
      'DELETE FROM signup_requests WHERE lower(email) = ?', user.email.toLowerCase())).rowCount || 0);
    // Account links: revoke the binding first (idempotent, keeps append-only
    // attestations, authority snapshots and delegations intact), then delete
    // the links nothing references. The referenced rows keep the pseudonymous
    // UUID attribution exactly like every other business record.
    cleared.registry_account_links_revoked = Number((await tx.run(
      'UPDATE registry_account_links SET revoked_at = ? WHERE account_id = ? AND revoked_at IS NULL', at, user.id)).rowCount || 0);
    cleared.registry_account_links_deleted = Number((await tx.run(`DELETE FROM registry_account_links
      WHERE account_id = ? AND NOT EXISTS (
        SELECT 1 FROM registry_authority_delegations d
          WHERE d.site_id = registry_account_links.site_id
            AND (d.grantor_link_id = registry_account_links.id OR d.recipient_link_id = registry_account_links.id))
        AND NOT EXISTS (SELECT 1 FROM registry_authority_snapshots s
          WHERE s.site_id = registry_account_links.site_id AND s.account_link_id = registry_account_links.id)
        AND NOT EXISTS (SELECT 1 FROM handover_attestations a
          WHERE a.site_id = registry_account_links.site_id AND a.account_link_id = registry_account_links.id)`,
    user.id)).rowCount || 0);
    if (!alreadyTombstoned) {
      await tx.run(`UPDATE users SET email = ?, name = ?, password_hash = '', password_algo = 'erased',
        disabled_at = COALESCE(disabled_at, ?) WHERE id = ?`,
      pseudonymisedEmail(user.id), TOMBSTONE_NAME, at, user.id);
    }
    const cutoff = new Date(now.getTime() - authEventsDays * 86_400_000).toISOString();
    const authEvents = Number((await tx.get('SELECT COUNT(*) AS n FROM auth_events WHERE user_id = ?', user.id)).n);
    const authEventsWithinWindow = Number((await tx.get('SELECT COUNT(*) AS n FROM auth_events WHERE user_id = ? AND created_at >= ?',
      user.id, cutoff)).n);
    const retained = { authEvents, authEventsWithinWindow, authEventsWindowDays: authEventsDays, note: TOMBSTONE_RETENTION_NOTE };
    if (!alreadyTombstoned) {
      // Exactly one success event per committed transition; a repeated run on
      // an already-tombstoned account records nothing.
      await tx.run(`INSERT INTO auth_events (id, user_id, event, outcome, detail_json, created_at)
        VALUES (?, ?, 'account.pseudonymised', 'success', ?, ?)`, randomUUID(), user.id, JSON.stringify({
        source: 'cli',
        changed: true,
        cleared,
      }), at);
    }
    return {
      applied: true, dryRun: false, mode: 'tombstone', userId: user.id,
      changed: !alreadyTombstoned, alreadyTombstoned, cleared, retained,
    };
  });
  return state;
}

async function resolveUser(executor, target) {
  const value = typeof target === 'string' ? target.trim() : '';
  const row = UUID.test(value)
    ? await executor.get('SELECT id FROM users WHERE id = ?', value.toLowerCase())
    : await executor.get('SELECT id FROM users WHERE lower(email) = ?', value.toLowerCase());
  if (!row) throw new RepositoryError(404, 'User not found.', 'ERASURE_USER_NOT_FOUND');
  return row.id;
}

async function sqliteSchema(executor) {
  const tables = (await executor.all("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'"))
    .map(row => row.name);
  const columns = new Map();
  const primaryKeys = new Map();
  const references = [];
  const appendOnly = new Map();
  for (const trigger of await executor.all(
    "SELECT name, tbl_name, sql FROM sqlite_master WHERE type = 'trigger'")) {
    if (/BEFORE\s+(?:UPDATE\s+OR\s+)?DELETE/i.test(trigger.sql ?? '')) appendOnly.set(trigger.tbl_name, trigger.name);
  }
  for (const table of tables) {
    const info = await executor.all(`PRAGMA table_info(${quote(table)})`);
    columns.set(table, new Map(info.map(column => [column.name, { nullable: column.notnull === 0 }])));
    const key = info.filter(column => column.pk > 0).sort((a, b) => a.pk - b.pk).map(column => column.name);
    primaryKeys.set(table, key.length === 1 ? key[0] : null);
    const foreignKeys = await executor.all(`PRAGMA foreign_key_list(${quote(table)})`);
    const grouped = new Map();
    for (const foreignKey of foreignKeys) {
      if (!grouped.has(foreignKey.id)) grouped.set(foreignKey.id, []);
      grouped.get(foreignKey.id).push(foreignKey);
    }
    for (const group of grouped.values()) {
      group.sort((a, b) => a.seq - b.seq);
      references.push({
        constraint: `fk_${table}_${group.map(foreignKey => foreignKey.from).join('_')}`,
        child: table,
        childColumns: group.map(foreignKey => foreignKey.from),
        parent: group[0].table,
        parentColumns: group.map(foreignKey => foreignKey.to),
        onDelete: String(group[0].on_delete ?? 'NO ACTION').toUpperCase(),
      });
    }
  }
  return { tables: new Set(tables), columns, primaryKeys, references, appendOnly };
}

async function pgSchema(executor) {
  const rows = await executor.all(`
    SELECT con.conname AS constraint_name,
           child.relname AS child,
           parent.relname AS parent,
           child_column.attname AS child_column,
           parent_column.attname AS parent_column,
           child_column.attnotnull AS not_null,
           con.confdeltype AS delete_action,
           key.ord AS ord
    FROM pg_constraint con
    JOIN pg_class child ON child.oid = con.conrelid
    JOIN pg_class parent ON parent.oid = con.confrelid
    JOIN LATERAL unnest(con.conkey, con.confkey) WITH ORDINALITY AS key(child_attnum, parent_attnum, ord) ON true
    JOIN pg_attribute child_column ON child_column.attrelid = con.conrelid AND child_column.attnum = key.child_attnum
    JOIN pg_attribute parent_column ON parent_column.attrelid = con.confrelid AND parent_column.attnum = key.parent_attnum
    WHERE con.contype = 'f'
      AND child.relnamespace = current_schema()::regnamespace
      AND parent.relnamespace = current_schema()::regnamespace
    ORDER BY con.conname, key.ord`);
  const keyRows = await executor.all(`
    SELECT table_name.relname AS table_name, column_name.attname AS column_name
    FROM pg_constraint con
    JOIN pg_class table_name ON table_name.oid = con.conrelid
    JOIN LATERAL unnest(con.conkey) WITH ORDINALITY AS key(attnum, ord) ON true
    JOIN pg_attribute column_name ON column_name.attrelid = con.conrelid AND column_name.attnum = key.attnum
    WHERE con.contype = 'p' AND table_name.relnamespace = current_schema()::regnamespace
    ORDER BY table_name.relname, key.ord`);
  const columns = new Map();
  const grouped = new Map();
  for (const row of rows) {
    if (!columns.has(row.child)) columns.set(row.child, new Map());
    columns.get(row.child).set(row.child_column, { nullable: !row.not_null });
    if (!grouped.has(row.constraint_name)) grouped.set(row.constraint_name, []);
    grouped.get(row.constraint_name).push(row);
  }
  const keys = new Map();
  for (const row of keyRows) {
    if (!keys.has(row.table_name)) keys.set(row.table_name, []);
    keys.get(row.table_name).push(row.column_name);
  }
  const primaryKeys = new Map([...keys].map(([table, names]) => [table, names.length === 1 ? names[0] : null]));
  const references = [...grouped.entries()].map(([constraint, group]) => ({
    constraint,
    child: group[0].child,
    childColumns: group.map(row => row.child_column),
    parent: group[0].parent,
    parentColumns: group.map(row => row.parent_column),
    onDelete: { c: 'CASCADE', n: 'SET NULL', r: 'RESTRICT', a: 'NO ACTION', d: 'SET DEFAULT' }[group[0].delete_action]
      ?? 'NO ACTION',
  }));
  const appendOnly = new Map();
  for (const row of await executor.all(`
    SELECT table_name.relname AS table_name, trigger.tgname AS trigger_name
    FROM pg_trigger trigger
    JOIN pg_class table_name ON table_name.oid = trigger.tgrelid
    WHERE NOT trigger.tgisinternal AND (trigger.tgtype & 8) <> 0
      AND table_name.relnamespace = current_schema()::regnamespace`)) {
    appendOnly.set(row.table_name, row.trigger_name);
  }
  const tables = new Set([...columns.keys(), ...primaryKeys.keys()]);
  return { tables, columns, primaryKeys, references, appendOnly };
}

async function readSchema(executor, dialect) {
  return dialect === 'pg' ? pgSchema(executor) : sqliteSchema(executor);
}

const anyEquals = (columns, { nullSafe = false } = {}) => `(${columns.map(column =>
  nullSafe ? `COALESCE(${quote(column)} = ?, FALSE)` : `${quote(column)} = ?`).join(' OR ')})`;
const valuesFor = (columns, userId) => columns.map(() => userId);

async function planGroups(executor, userId, schema) {
  const groups = new Map();
  const group = table => {
    if (!groups.has(table)) {
      groups.set(table, { table, account: [], deleteWork: [], anonymize: [], attachments: [], blocked: [] });
    }
    return groups.get(table);
  };
  const userReferences = schema.references.filter(reference =>
    reference.parent === 'users' && reference.childColumns.length === 1 && reference.parentColumns.length === 1);
  for (const reference of userReferences) {
    const table = reference.child;
    const column = reference.childColumns[0];
    // auth_events.user_id is a users reference, but the FK anonymises the
    // rows when the account is deleted: the FK ON DELETE SET NULL turns
    // them into anonymous rows, so no pruning is needed and there is no
    // blocker. Other append-only references stay blocked untouched.
    if (table === 'auth_events' && column === 'user_id') continue;
    const target = group(table);
    const key = `${table}.${column}`;
    if (ACCOUNT_COLUMNS.get(table)?.includes(column)) target.account.push(column);
    else if (table === 'attachments' && column === 'uploaded_by') target.attachments.push(column);
    else if (BLOCKING_ATTRIBUTIONS.has(key)) target.blocked.push({ column, constraint: BLOCKING_ATTRIBUTIONS.get(key).constraint });
    else if (schema.appendOnly.has(table)) target.blocked.push({ column, constraint: schema.appendOnly.get(table) });
    else if (COUPLED_ATTRIBUTIONS.has(key)) target.blocked.push({ column, constraint: COUPLED_ATTRIBUTIONS.get(key).constraint });
    else if (schema.columns.get(table)?.get(column)?.nullable) target.anonymize.push(column);
    else target.deleteWork.push(column);
  }
  const planned = [];
  for (const entry of groups.values()) {
    const accountColumns = [...new Set(entry.account)];
    const workColumns = [...new Set(entry.deleteWork)];
    const attachmentColumns = [...new Set(entry.attachments)];
    const deleteColumns = [...new Set([...accountColumns, ...workColumns, ...attachmentColumns])];
    const deleted = deleteColumns.length === 0 ? 0
      : Number((await executor.get(`SELECT COUNT(*) AS n FROM ${quote(entry.table)} WHERE ${anyEquals(deleteColumns)}`,
        ...valuesFor(deleteColumns, userId))).n);
    const accountDeleted = accountColumns.length === 0 ? 0
      : Number((await executor.get(`SELECT COUNT(*) AS n FROM ${quote(entry.table)} WHERE ${anyEquals(accountColumns)}`,
        ...valuesFor(accountColumns, userId))).n);
    const excluded = [...accountColumns, ...attachmentColumns];
    const workDeleted = workColumns.length === 0 ? 0
      : Number((await executor.get(`SELECT COUNT(*) AS n FROM ${quote(entry.table)} WHERE ${anyEquals(workColumns)}
          ${excluded.length ? `AND NOT ${anyEquals(excluded, { nullSafe: true })}` : ''}`,
      ...valuesFor(workColumns, userId), ...valuesFor(excluded, userId))).n);
    const anonymized = entry.anonymize.length === 0 ? 0
      : Number((await executor.get(`SELECT COUNT(*) AS n FROM ${quote(entry.table)} WHERE ${anyEquals(entry.anonymize)}
          ${deleteColumns.length ? `AND NOT ${anyEquals(deleteColumns, { nullSafe: true })}` : ''}`,
      ...valuesFor(entry.anonymize, userId), ...valuesFor(deleteColumns, userId))).n);
    const blockedColumns = entry.blocked.map(entry => entry.column);
    const blockedRows = blockedColumns.length === 0 ? 0
      : Number((await executor.get(`SELECT COUNT(*) AS n FROM ${quote(entry.table)} WHERE ${anyEquals(blockedColumns)}`,
        ...valuesFor(blockedColumns, userId))).n);
    planned.push({ ...entry, deleteColumns, deleted, accountDeleted, workDeleted, anonymized, blockedRows });
  }
  return planned;
}

async function countBlockers(executor, userId, schema, planned) {
  const byTable = new Map(planned.filter(entry => entry.deleted > 0 && entry.deleteColumns.length).map(entry => [entry.table, entry]));
  const blockers = [];
  for (const parent of byTable.values()) {
    const parentQuery = columns => `SELECT ${columns.map(column => `p.${quote(column)}`).join(', ')}
      FROM ${quote(parent.table)} p
      WHERE (${parent.deleteColumns.map(column => `p.${quote(column)} = ?`).join(' OR ')})`;
    for (const reference of schema.references) {
      if (reference.parent !== parent.table || reference.childColumns.length === 0 ||
          reference.childColumns.length !== reference.parentColumns.length) continue;
      if (['CASCADE', 'SET NULL'].includes(reference.onDelete)) continue;
      if (!schema.tables.has(reference.child)) continue;
      const child = byTable.get(reference.child);
      const childExclusion = child?.deleteColumns.length
        ? `AND NOT (${child.deleteColumns.map(column => `COALESCE(c.${quote(column)} = ?, FALSE)`).join(' OR ')})`
        : '';
      const rows = Number((await executor.get(`SELECT COUNT(*) AS n FROM ${quote(reference.child)} c
        WHERE (${reference.childColumns.map(column => `c.${quote(column)}`).join(', ')})
          IN (${parentQuery(reference.parentColumns)}) ${childExclusion}`,
      ...valuesFor(parent.deleteColumns, userId), ...valuesFor(child?.deleteColumns ?? [], userId))).n);
      if (rows > 0) {
        blockers.push({ constraint: reference.constraint, table: reference.child,
          column: reference.childColumns[0], parent: parent.table, rows });
      }
    }
  }
  return blockers;
}

async function frozenAttachmentBlocker(executor, userId) {
  const row = await executor.get(`SELECT COUNT(*) AS n
    FROM handover_revision_refs r
    JOIN handover_dossier_revisions revision ON revision.id = r.revision_id
    JOIN attachments a ON CAST(a.id AS TEXT) = r.ref_id
    WHERE a.uploaded_by = ? AND r.ref_kind IN ('document', 'evidence')
      AND revision.status IN ('published', 'superseded')`, userId);
  return Number(row.n) > 0 ? [{ constraint: 'handover_revision_refs.ref_id',
    table: 'handover_revision_refs', column: 'ref_id', parent: 'attachments', rows: Number(row.n) }] : [];
}

async function issuedRevisionBlocker(executor, userId) {
  const row = await executor.get(`SELECT COUNT(*) AS n
    FROM attachments a
    JOIN document_revision_events e ON e.revision_id = a.entity_id
    WHERE a.uploaded_by = ? AND a.entity_type = 'document_revision' AND e.event = 'issued'`, userId);
  return Number(row.n) > 0 ? [{ constraint: 'document_revision_events.issued',
    table: 'document_revision_events', column: 'revision_id', parent: 'attachments', rows: Number(row.n) }] : [];
}

async function issuedDocumentBlocker(executor, userId) {
  // Deleting the register head cascades to its revisions and their events.
  // An issued revision is evidence even when someone else authored it.
  const row = await executor.get(`SELECT COUNT(*) AS n
    FROM documents d
    JOIN document_revisions r ON r.document_id = d.id
    JOIN document_revision_events e ON e.revision_id = r.id
    WHERE d.created_by = ? AND e.event = 'issued'`, userId);
  return Number(row.n) > 0 ? [{ constraint: 'document_revision_events.issued_document',
    table: 'document_revision_events', column: 'revision_id', parent: 'documents', rows: Number(row.n) }] : [];
}

async function handoverReferenceBlockers(executor, userId) {
  const blockers = [];
  const count = async (sql, ...values) => Number((await executor.get(sql, ...values)).n);
  const places = await count(`SELECT COUNT(*) AS n FROM handover_revision_refs r
    JOIN places p ON CAST(p.id AS TEXT) = r.ref_id
    WHERE r.ref_kind = 'place' AND p.created_by = ?`, userId);
  if (places) blockers.push({ constraint: 'handover_revision_refs.place', table: 'places',
    column: 'created_by', parent: 'handover_revision_refs', rows: places });
  const documents = await count(`SELECT COUNT(*) AS n FROM handover_revision_refs r
    JOIN documents d ON CAST(d.id AS TEXT) = r.ref_id
    WHERE r.ref_kind = 'document' AND d.created_by = ?`, userId);
  if (documents) blockers.push({ constraint: 'handover_revision_refs.document', table: 'documents',
    column: 'created_by', parent: 'handover_revision_refs', rows: documents });
  return blockers;
}

async function activeExecutionLinkBlocker(executor, userId) {
  const row = await executor.get(`SELECT COUNT(*) AS n FROM handover_execution_links
    WHERE created_by_id = ? AND revoked_at IS NULL`, userId);
  return Number(row.n) > 0 ? [{ constraint: 'handover_execution_links_active', table: 'handover_execution_links',
    column: 'created_by_id', parent: 'handover_execution_links', rows: Number(row.n) }] : [];
}

async function lockedAttestationRequirementBlocker(executor, userId) {
  const row = await executor.get(`SELECT COUNT(*) AS n
    FROM handover_attestation_requirements requirement
    WHERE (requirement.created_by_id = ? OR requirement.updated_by_id = ?)
      AND EXISTS (SELECT 1 FROM handover_attestations attestation
        WHERE attestation.revision_id = requirement.revision_id)`, userId, userId);
  return Number(row.n) > 0 ? [{ constraint: 'handover_attestation_requirements_locked',
    table: 'handover_attestation_requirements', column: 'created_by_id', parent: 'handover_attestation_requirements',
    rows: Number(row.n) }] : [];
}

async function attachmentDomainBlockers(executor, userId) {
  const blockers = [];
  const count = async (sql, ...values) => Number((await executor.get(sql, ...values)).n);
  const message = await count(`SELECT COUNT(*) AS n FROM attachments a
    JOIN client_messages m ON m.id = a.entity_id
    WHERE a.uploaded_by = ? AND a.entity_type = 'client_message'
      AND m.state NOT IN ('draft', 'rejected')`, userId);
  if (message) blockers.push({ constraint: 'client_messages.state', table: 'attachments',
    column: 'uploaded_by', parent: 'client_messages', rows: message });
  const correspondence = await count(`SELECT COUNT(*) AS n FROM attachments a
    JOIN correspondence c ON c.id = a.entity_id
    WHERE a.uploaded_by = ? AND a.entity_type = 'correspondence'
      AND (c.status IN ('closed', 'cancelled') OR EXISTS (
        SELECT 1 FROM correspondence_events e WHERE e.correspondence_id = c.id AND e.event = 'transmitted'))`, userId);
  if (correspondence) blockers.push({ constraint: 'correspondence_events.transmitted', table: 'attachments',
    column: 'uploaded_by', parent: 'correspondence', rows: correspondence });
  const ncr = await count(`SELECT COUNT(*) AS n FROM attachments a
    JOIN quality_ncrs n ON n.id = a.entity_id
    WHERE a.uploaded_by = ? AND a.entity_type = 'quality_ncr'
      AND n.status IN ('resolution_verified', 'closed', 'cancelled')`, userId);
  if (ncr) blockers.push({ constraint: 'quality_ncrs_evidence_frozen', table: 'attachments',
    column: 'uploaded_by', parent: 'quality_ncrs', rows: ncr });
  for (const [entityType, constraint] of [
    ['quality_ncr_response', 'quality_ncr_responses_evidence_frozen'],
    ['quality_ncr_event', 'quality_ncr_events_evidence_frozen'],
  ]) {
    const rows = await count(`SELECT COUNT(*) AS n FROM attachments
      WHERE uploaded_by = ? AND entity_type = ?`, userId, entityType);
    if (rows) blockers.push({ constraint, table: 'attachments', column: 'uploaded_by',
      parent: entityType, rows });
  }
  const wir = await count(`SELECT COUNT(*) AS n FROM attachments a
    JOIN quality_wirs w ON w.id = a.entity_id
    WHERE a.uploaded_by = ? AND a.entity_type = 'quality_wir' AND w.status <> 'requested'`, userId);
  if (wir) blockers.push({ constraint: 'quality_wirs_evidence_frozen', table: 'attachments',
    column: 'uploaded_by', parent: 'quality_wirs', rows: wir });
  return blockers;
}

async function ownerBlocker(executor, userId) {
  // A site must never be left without an enabled owner after the erasee's
  // membership rows are removed. Mirrors the retention safety rule.
  const row = await executor.get(`SELECT COUNT(DISTINCT m.site_id) AS n
    FROM site_members m
    WHERE m.user_id = ? AND m.role = 'owner'
      AND NOT EXISTS (SELECT 1 FROM site_members other
        JOIN users u ON u.id = other.user_id
        WHERE other.site_id = m.site_id AND other.role = 'owner'
          AND other.user_id <> m.user_id AND u.disabled_at IS NULL AND u.restricted_at IS NULL)`, userId);
  return Number(row.n) > 0 ? [{ constraint: 'site_members_owner_required',
    table: 'site_members', column: 'user_id', parent: 'sites', rows: Number(row.n) }] : [];
}

async function businessRecordBlockers(executor, userId) {
  const blockers = [];
  const count = async (sql, ...values) => Number((await executor.get(sql, ...values)).n);
  const messages = await count(`SELECT COUNT(*) AS n FROM client_messages
    WHERE created_by = ? AND state NOT IN ('draft', 'rejected', 'cancelled')`, userId);
  if (messages) blockers.push({ constraint: 'client_messages.state', table: 'client_messages',
    column: 'created_by', parent: 'client_messages', rows: messages });
  const correspondence = await count(`SELECT COUNT(*) AS n FROM correspondence c
    WHERE c.created_by = ? AND (c.status IN ('closed', 'cancelled') OR EXISTS (
      SELECT 1 FROM correspondence_events e WHERE e.correspondence_id = c.id AND e.event = 'transmitted'))`, userId);
  if (correspondence) blockers.push({ constraint: 'correspondence_events.transmitted', table: 'correspondence',
    column: 'created_by', parent: 'correspondence', rows: correspondence });
  const ncrs = await count(`SELECT COUNT(*) AS n FROM quality_ncrs
    WHERE created_by = ? AND status IN ('resolution_verified', 'closed', 'cancelled')`, userId);
  if (ncrs) blockers.push({ constraint: 'quality_ncrs_evidence_frozen', table: 'quality_ncrs',
    column: 'created_by', parent: 'quality_ncrs', rows: ncrs });
  const wirs = await count(`SELECT COUNT(*) AS n FROM quality_wirs
    WHERE requested_by_id = ? AND status <> 'requested'`, userId);
  if (wirs) blockers.push({ constraint: 'quality_wirs_evidence_frozen', table: 'quality_wirs',
    column: 'requested_by_id', parent: 'quality_wirs', rows: wirs });
  return blockers;
}

function deletionOrder(planned, schema) {
  const tables = new Set(planned.filter(entry => entry.deleted > 0).map(entry => entry.table));
  const dependsOn = new Map([...tables].map(table => [table, new Set()]));
  for (const reference of schema.references) {
    if (reference.childColumns.length === 0 || reference.childColumns.length !== reference.parentColumns.length) continue;
    // The database removes or detaches these children itself; they must not
    // create an ordering dependency, and a bidirectional FK pair would cycle.
    if (['CASCADE', 'SET NULL'].includes(reference.onDelete)) continue;
    if (tables.has(reference.child) && tables.has(reference.parent) && reference.child !== reference.parent) {
      dependsOn.get(reference.parent).add(reference.child);
    }
  }
  const order = [];
  while (order.length < tables.size) {
    const ready = [...tables].filter(table => !order.includes(table) &&
      [...dependsOn.get(table)].every(child => order.includes(child)));
    if (ready.length === 0) throw new RepositoryError(409, 'The erasure plan has a circular reference.', 'ERASURE_CYCLE');
    order.push(...ready);
  }
  return order;
}

export async function planErasure(executor, target, {
  now = new Date(), authEventsDays = AUTH_EVENTS_WINDOW_DAYS, dialect,
} = {}) {
  const userId = await resolveUser(executor, target);
  const account = await executor.get('SELECT email FROM users WHERE id = ?', userId);
  const schema = await readSchema(executor, dialect ?? dialectOf(executor));
  const planned = await planGroups(executor, userId, schema);
  const blockers = await countBlockers(executor, userId, schema, planned);
  for (const entry of planned) {
    for (const blocked of entry.blocked) {
      if (entry.blockedRows > 0) blockers.push({
        constraint: blocked.constraint,
        table: entry.table, column: blocked.column, parent: 'users', rows: entry.blockedRows,
      });
    }
  }
  blockers.push(...await frozenAttachmentBlocker(executor, userId));
  blockers.push(...await issuedRevisionBlocker(executor, userId));
  blockers.push(...await issuedDocumentBlocker(executor, userId));
  blockers.push(...await handoverReferenceBlockers(executor, userId));
  blockers.push(...await activeExecutionLinkBlocker(executor, userId));
  blockers.push(...await lockedAttestationRequirementBlocker(executor, userId));
  blockers.push(...await attachmentDomainBlockers(executor, userId));
  blockers.push(...await ownerBlocker(executor, userId));
  blockers.push(...await businessRecordBlockers(executor, userId));
  const invitationRecipients = Number((await executor.get(
    'SELECT COUNT(*) AS n FROM invitations WHERE lower(email) = ? AND created_by <> ?',
    account.email.toLowerCase(), userId)).n);
  const signupRequests = Number((await executor.get(
    'SELECT COUNT(*) AS n FROM signup_requests WHERE lower(email) = ?', account.email.toLowerCase())).n);
  const cutoff = new Date(now.getTime() - authEventsDays * 86_400_000).toISOString();
  const authEvents = Number((await executor.get('SELECT COUNT(*) AS n FROM auth_events WHERE user_id = ?', userId)).n);
  const authEventsWithinWindow = Number((await executor.get('SELECT COUNT(*) AS n FROM auth_events WHERE user_id = ? AND created_at >= ?',
    userId, cutoff)).n);
  const attachments = planned.find(entry => entry.table === 'attachments' && entry.deleteColumns.length)
    ?.deleted ?? 0;
  const work = planned
    .filter(entry => entry.table !== 'attachments' && (entry.workDeleted > 0 || entry.anonymized > 0))
    .map(entry => ({ table: entry.table, deleted: entry.workDeleted, anonymized: entry.anonymized }));
  const accountRows = planned.filter(entry => entry.accountDeleted > 0)
    .map(entry => ({ table: entry.table, rows: entry.accountDeleted }));
  if (invitationRecipients > 0) accountRows.push({ table: 'invitations (recipient email)', rows: invitationRecipients });
  if (signupRequests > 0) accountRows.push({ table: 'signup_requests (recipient email)', rows: signupRequests });
  return {
    dryRun: true,
    applied: false,
    userId,
    account: [{ table: 'users', rows: 1 }, ...accountRows],
    invitationRecipients,
    signupRequests,
    work,
    attachments,
    requiresForceWithWork: work.length > 0 || attachments > 0,
    blockers,
    retained: {
      authEvents,
      authEventsWithinWindow,
      authEventsWindowDays: authEventsDays,
      note: 'Authentication events are append-only and are anonymised by the foreign key when the account is deleted: the rows survive with a null user reference, so no identity is retained. The 90-day window is unchanged; older events are removed only by the separate privileged retention procedure.',
    },
  };
}

function storageFromEnv(env) {
  if (!(env.S3_ENDPOINT && env.S3_BUCKET && env.S3_ACCESS_KEY && env.S3_SECRET_KEY)) return null;
  return new S3Storage({ env });
}

export async function applyErasure(db, target, {
  forceWithWork = false, now = new Date(), authEventsDays = AUTH_EVENTS_WINDOW_DAYS, storage, env = process.env,
  dialect: providedDialect,
} = {}) {
  const objectStorage = storage === undefined ? storageFromEnv(env) : storage;
  const dialect = providedDialect ?? dialectOf(db);
  let locators = [];
  let objectEventId = null;
  let result;
  try {
    result = await db.transaction(async tx => {
      let plan = await planErasure(tx, target, { now, authEventsDays, dialect });
      // Serialize every site-scoped write that could add rows to the plan, then
      // compute the authoritative plan under those locks.
      await tx.run(`UPDATE sites SET id = id WHERE id IN (
        SELECT site_id FROM site_members WHERE user_id = ?
        UNION SELECT site_id FROM attachments WHERE uploaded_by = ?
        UNION SELECT site_id FROM documents WHERE created_by = ?
        UNION SELECT site_id FROM client_messages WHERE created_by = ?
        UNION SELECT site_id FROM correspondence WHERE created_by = ?
        UNION SELECT site_id FROM quality_ncrs WHERE created_by = ?
        UNION SELECT site_id FROM quality_wirs WHERE requested_by_id = ?
        UNION SELECT site_id FROM handover_execution_links WHERE created_by_id = ?
        UNION SELECT site_id FROM handover_attestation_requirements
          WHERE created_by_id = ? OR updated_by_id = ?)`,
      plan.userId, plan.userId, plan.userId, plan.userId, plan.userId, plan.userId, plan.userId,
      plan.userId, plan.userId, plan.userId);
      plan = await planErasure(tx, target, { now, authEventsDays, dialect });
      if (plan.requiresForceWithWork && !forceWithWork) {
        throw new RepositoryError(409, 'The erasure plan contains work rows. Re-run with --force-with-work after reviewing the plan.',
          'ERASURE_WORK_REQUIRES_FORCE');
      }
      if (plan.blockers.length) {
        throw new RepositoryError(409, 'The erasure plan is blocked by integrity constraints. Resolve them before applying.',
          'ERASURE_BLOCKED');
      }
      if (plan.attachments > 0 && !objectStorage) {
        throw new RepositoryError(409, 'Attachment objects require configured object storage before the erasure can be applied.',
          'ERASURE_STORAGE_REQUIRED');
      }
      const schema = await readSchema(tx, dialect);
      const planned = await planGroups(tx, plan.userId, schema);
      const account = await tx.get('SELECT email FROM users WHERE id = ?', plan.userId);
      const deleted = {};
      const order = deletionOrder(planned, schema);
      if (plan.invitationRecipients > 0 && !order.includes('invitations')) order.push('invitations');
      for (const table of order) {
        const entry = planned.find(candidate => candidate.table === table);
        if (table === 'site_members') {
          await tx.run('UPDATE sites SET id = id WHERE id IN (SELECT site_id FROM site_members WHERE user_id = ?)',
            plan.userId);
          if ((await ownerBlocker(tx, plan.userId)).length) {
            throw new RepositoryError(409, 'The erasure plan is blocked by integrity constraints. Resolve them before applying.',
              'ERASURE_BLOCKED');
          }
        }
        if (table === 'documents') {
          await tx.run('UPDATE sites SET id = id WHERE id IN (SELECT site_id FROM documents WHERE created_by = ?)',
            plan.userId);
          if ((await issuedDocumentBlocker(tx, plan.userId)).length ||
              (await handoverReferenceBlockers(tx, plan.userId)).length) {
            throw new RepositoryError(409, 'The erasure plan is blocked by integrity constraints. Resolve them before applying.',
              'ERASURE_BLOCKED');
          }
        }
        if (table === 'places') {
          await tx.run('UPDATE sites SET id = id WHERE id IN (SELECT site_id FROM places WHERE created_by = ?)',
            plan.userId);
          if ((await handoverReferenceBlockers(tx, plan.userId)).length) {
            throw new RepositoryError(409, 'The erasure plan is blocked by integrity constraints. Resolve them before applying.',
              'ERASURE_BLOCKED');
          }
        }
        if (table === 'handover_execution_links') {
          await tx.run(`UPDATE sites SET id = id WHERE id IN
            (SELECT site_id FROM handover_execution_links WHERE created_by_id = ?)`, plan.userId);
          if ((await activeExecutionLinkBlocker(tx, plan.userId)).length) {
            throw new RepositoryError(409, 'The erasure plan is blocked by integrity constraints. Resolve them before applying.',
              'ERASURE_BLOCKED');
          }
        }
        if (table === 'handover_attestation_requirements') {
          await tx.run(`UPDATE sites SET id = id WHERE id IN
            (SELECT site_id FROM handover_attestation_requirements WHERE created_by_id = ? OR updated_by_id = ?)`,
          plan.userId, plan.userId);
          if ((await lockedAttestationRequirementBlocker(tx, plan.userId)).length) {
            throw new RepositoryError(409, 'The erasure plan is blocked by integrity constraints. Resolve them before applying.',
              'ERASURE_BLOCKED');
          }
        }
        if (['client_messages', 'correspondence', 'quality_ncrs', 'quality_wirs'].includes(table)) {
          const column = table === 'quality_wirs' ? 'requested_by_id' : 'created_by';
          await tx.run(`UPDATE sites SET id = id WHERE id IN (SELECT site_id FROM ${quote(table)} WHERE ${quote(column)} = ?)`,
            plan.userId);
          if ((await businessRecordBlockers(tx, plan.userId)).length) {
            throw new RepositoryError(409, 'The erasure plan is blocked by integrity constraints. Resolve them before applying.',
              'ERASURE_BLOCKED');
          }
        }
        if (table === 'attachments') {
          // Serialize with dossier publication, then release draft references
          // and re-check the frozen ones inside the same transaction.
          await tx.run('UPDATE sites SET id = id WHERE id IN (SELECT site_id FROM attachments WHERE uploaded_by = ?)',
            plan.userId);
          if ((await frozenAttachmentBlocker(tx, plan.userId)).length) {
            throw new RepositoryError(409, 'The erasure plan is blocked by integrity constraints. Resolve them before applying.',
              'ERASURE_BLOCKED');
          }
          if ((await issuedRevisionBlocker(tx, plan.userId)).length) {
            throw new RepositoryError(409, 'The erasure plan is blocked by integrity constraints. Resolve them before applying.',
              'ERASURE_BLOCKED');
          }
          if ((await attachmentDomainBlockers(tx, plan.userId)).length) {
            throw new RepositoryError(409, 'The erasure plan is blocked by integrity constraints. Resolve them before applying.',
              'ERASURE_BLOCKED');
          }
          await tx.run(`DELETE FROM handover_revision_refs
            WHERE ref_id IN (SELECT CAST(id AS TEXT) FROM attachments WHERE uploaded_by = ?)
              AND ref_kind IN ('document', 'evidence')
              AND revision_id IN (SELECT id FROM handover_dossier_revisions WHERE status = 'draft')`, plan.userId);
          const removedAttachments = await tx.all(
            `DELETE FROM attachments WHERE ${anyEquals(entry.deleteColumns)} RETURNING storage_locator`,
            ...valuesFor(entry.deleteColumns, plan.userId));
          locators = removedAttachments.map(row => row.storage_locator);
          deleted.attachments = removedAttachments.length;
          if (locators.length) {
            if (!objectStorage) {
              throw new RepositoryError(409, 'Attachment objects require configured object storage before the erasure can be applied.',
                'ERASURE_STORAGE_REQUIRED');
            }
            // Durable before the rows disappear: an append-only record of the
            // keys still to delete lets a failed object deletion be retried.
            objectEventId = randomUUID();
            await tx.run(`INSERT INTO auth_events (id, user_id, event, outcome, detail_json, created_at)
              VALUES (?, ?, 'account.erasure_objects_pending', 'pending', ?, ?)`, objectEventId, plan.userId,
            JSON.stringify({ count: locators.length, locators }), now.toISOString());
          }
          continue;
        }
        const affected = table === 'invitations'
          ? await tx.run(`DELETE FROM invitations WHERE created_by = ? OR lower(email) = ?`,
            plan.userId, account.email.toLowerCase())
          : await tx.run(`DELETE FROM ${quote(table)} WHERE ${anyEquals(entry.deleteColumns)}`,
            ...valuesFor(entry.deleteColumns, plan.userId));
        deleted[table] = Number(affected.rowCount || 0);
      }
      const removedSignupRequests = await tx.run('DELETE FROM signup_requests WHERE lower(email) = ?',
        account.email.toLowerCase());
      if (Number(removedSignupRequests.rowCount || 0) > 0) {
        deleted.signup_requests = Number(removedSignupRequests.rowCount || 0);
      }
      const anonymized = {};
      for (const entry of planned) {
        for (const column of entry.anonymize) {
          const affected = await tx.run(`UPDATE ${quote(entry.table)} SET ${quote(column)} = NULL WHERE ${quote(column)} = ?`,
            plan.userId);
          anonymized[entry.table] = (anonymized[entry.table] ?? 0) + Number(affected.rowCount || 0);
        }
      }
      // Record the erasure before the account goes away: auth_events is
      // append-only and its user_id references users, so the event must be
      // inserted while the account still exists. The foreign key's
      // ON DELETE SET NULL then anonymises it together with the pending
      // object event and every other event of the account, which is exactly
      // the pure anonymisation the append-only exception allows.
      const removed = { ...deleted, users: 1 };
      const changed = Object.fromEntries(Object.entries(anonymized).filter(([, rows]) => rows > 0));
      await tx.run(`INSERT INTO auth_events (id, user_id, event, outcome, detail_json, created_at)
        VALUES (?, ?, 'account.erased', 'success', ?, ?)`, randomUUID(), plan.userId, JSON.stringify({
        source: 'cli',
        forced: forceWithWork,
        deleted: removed,
        anonymized: changed,
        blockers: 0,
        ...(objectEventId ? { object_event_id: objectEventId } : {}),
      }), now.toISOString());
      const removedRows = await tx.run('DELETE FROM users WHERE id = ?', plan.userId);
      if (Number(removedRows.rowCount || 0) !== 1) {
        throw new RepositoryError(409, 'The account changed during the erasure.', 'ERASURE_CONFLICT');
      }
      return { applied: true, dryRun: false, userId: plan.userId, deleted: removed, anonymized: changed,
        attachments: deleted.attachments ?? plan.attachments, blockers: [], retained: plan.retained,
        ...(objectEventId ? { objectEventId } : {}) };
    });
  } catch (error) {
    if (error instanceof RepositoryError) throw error;
    // A driver message can name a row value. Keep the failure fixed and opaque.
    throw new RepositoryError(409, 'The erasure could not be applied because a database constraint refused it.',
      'ERASURE_BLOCKED');
  }
  if (locators.length) {
    let objectsDeleted = 0;
    for (const locator of locators) {
      try { await objectStorage.delete(locator); objectsDeleted++; }
      catch { /* Report the shortfall without echoing an object key. */ }
    }
    const pending = locators.length - objectsDeleted;
    // The account is gone, so the event is written with a null user reference:
    // same treatment as the pending event and as retryObjectDeletions. The
    // pending event remains the durable record; whether this one landed is
    // surfaced through recordWritten instead of swallowed silently.
    let recordWritten = false;
    try {
      await db.run(`INSERT INTO auth_events (id, user_id, event, outcome, detail_json, created_at)
        VALUES (?, NULL, 'account.erasure_objects_deleted', ?, ?, ?)`, randomUUID(),
      pending === 0 ? 'success' : 'failure',
      JSON.stringify({ pending_event_id: result.objectEventId, selected: locators.length, deleted: objectsDeleted, pending }),
      new Date().toISOString());
      recordWritten = true;
    } catch { /* The pending event remains the durable record. */ }
    result.attachmentObjects = { selected: locators.length, deleted: objectsDeleted, pending,
      eventId: result.objectEventId, recordWritten };
  }
  return result;
}

export async function retryObjectDeletions(db, eventId, { storage, env = process.env } = {}) {
  if (!UUID.test(String(eventId ?? ''))) {
    throw new RepositoryError(400, 'A pending object deletion event id is required.', 'INVALID_COMMAND');
  }
  const row = await db.get(`SELECT detail_json FROM auth_events
    WHERE id = ? AND event = 'account.erasure_objects_pending'`, eventId);
  if (!row) throw new RepositoryError(404, 'Pending object deletion record not found.', 'ERASURE_OBJECTS_NOT_FOUND');
  const objectStorage = storage === undefined ? storageFromEnv(env) : storage;
  if (!objectStorage) {
    throw new RepositoryError(409, 'Object storage must be configured to retry object deletions.',
      'ERASURE_STORAGE_REQUIRED');
  }
  const locators = JSON.parse(row.detail_json).locators;
  let deleted = 0;
  for (const locator of locators) {
    try { await objectStorage.delete(locator); deleted++; }
    catch { /* Keep going: one failed key must not stop the rest. */ }
  }
  const pending = locators.length - deleted;
  await db.run(`INSERT INTO auth_events (id, user_id, event, outcome, detail_json, created_at)
    VALUES (?, NULL, 'account.erasure_objects_deleted', ?, ?, ?)`, randomUUID(),
  pending === 0 ? 'success' : 'failure',
  JSON.stringify({ pending_event_id: eventId, selected: locators.length, deleted, pending }),
  new Date().toISOString());
  return { applied: pending === 0, eventId, selected: locators.length, deleted, pending };
}

export function printErasure(result) {
  console.log(JSON.stringify(result));
}

async function main(argv, env) {
  const options = parseErasureArgs(argv);
  // Inspection only: a dry run must not migrate or seed the database.
  const db = await openDb(undefined, { migrate: false });
  try {
    const result = options.retryObjects
      ? await retryObjectDeletions(db, options.retryObjects, { env })
      : options.mode === 'tombstone'
        ? options.apply
          ? await applyTombstone(db, options.target)
          : { ...await planTombstone(db, options.target), dryRun: true, applied: false }
        : options.apply
          ? await applyErasure(db, options.target, { forceWithWork: options.forceWithWork, env })
          : { ...await planErasure(db, options.target), dryRun: true, applied: false };
    if (options.json) printErasure(result);
    else if (options.retryObjects) {
      console.log(`Object deletions: ${result.deleted}/${result.selected}; pending: ${result.pending}.`);
    }
    else if (options.mode === 'tombstone' && options.apply) {
      console.log(result.changed
        ? 'Tombstone applied: account pseudonymised and access state cleared.'
        : 'Account already pseudonymised; nothing changed.');
      console.log(`Access rows cleared: ${Object.values(result.cleared).reduce((total, rows) => total + rows, 0)}.`);
      console.log(`Authentication events retained (pseudonymous user id): ${result.retained.authEvents} (append-only, ${result.retained.authEventsWindowDays}-day window).`);
    }
    else if (options.mode === 'tombstone') {
      console.log('Tombstone plan (dry run, nothing written)');
      console.log(`Account row pseudonymised: 1`);
      console.log(`Access data rows: ${result.account.reduce((total, row) => total + row.rows, 0)}`);
      if (result.lastOwnerSites.length) {
        console.log(`Refused: the account is the last enabled owner of ${result.lastOwnerSites.length} site(s); transfer ownership first.`);
      }
      if (result.demoSandbox) console.log('Refused: demo accounts are managed by the demo retention policy.');
      console.log(`Authentication events retained (pseudonymous user id): ${result.retained.authEvents} (append-only, ${result.retained.authEventsWindowDays}-day window).`);
    }
    else if (options.apply) {
      console.log(`Erasure applied. Account rows removed: ${result.deleted.users ?? 1}.`);
      if (result.attachmentObjects) {
        console.log(`Attachment objects deleted: ${result.attachmentObjects.deleted}/${result.attachmentObjects.selected}; pending: ${result.attachmentObjects.pending}.`);
        if (result.attachmentObjects.recordWritten === false) {
          console.log('Note: the object-deletion record could not be written. The pending record remains the durable one; retry object deletions with the pending event id.');
        }
        if (result.attachmentObjects.pending > 0) {
          console.log(`Retry with --retry-objects ${result.attachmentObjects.eventId}.`);
          process.exitCode = 1;
        }
      }
      console.log(`Authentication events retained (anonymised, no identity): ${result.retained.authEvents} (append-only, ${result.retained.authEventsWindowDays}-day window).`);
    } else {
      console.log('Erasure plan (dry run, nothing written)');
      console.log(`Account rows: 1`);
      console.log(`Account data rows: ${result.account.reduce((total, row) => total + row.rows, 0)}`);
      console.log(`Work rows: ${result.work.reduce((total, row) => total + row.deleted, 0)} (require --force-with-work)`);
      console.log(`Attachments: ${result.attachments}`);
      console.log(`Blocked references: ${result.blockers.length}`);
      console.log(`Authentication events retained (anonymised, no identity): ${result.retained.authEvents} (append-only, ${result.retained.authEventsWindowDays}-day window)`);
    }
    if ((options.apply && result.attachmentObjects?.pending > 0) || (options.retryObjects && result.pending > 0)) {
      process.exitCode = 1;
    }
    return result;
  } finally {
    if (db.isOpen) await closeDb(db);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    await main(process.argv.slice(2), process.env);
  } catch (error) {
    // Fixed messages only: never echo the supplied email, an id or driver details.
    console.error(error instanceof RepositoryError ? error.message : 'Erasure request failed.');
    process.exitCode = 1;
  }
}
