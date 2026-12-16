// Read-only data-subject report (D12): per-table row counts for a selected
// subject, with data-map classification and right-category hints.
//
// The report never modifies a table, never reads row content beyond the counts
// and never prints personal values: no emails, names, file names, hashes,
// tokens, IP addresses or free text. The subject is echoed only as its internal
// UUID (pseudonymous) and the supplied email or employee number is never
// repeated. Errors are fixed, opaque strings.
//
// Traversal is conservative by design:
//   * user root      every single-column foreign key referencing users (the
//                    same relation set the erasure plan groups), plus the
//                    recipient rows matched on the account email, the audit
//                    actor plain-text column and auth-event totals;
//   * person root    declared foreign-key children matched on their composite
//                    (site_id, person_id) key, one level, bounded and
//                    cycle-safe by construction because each table is visited
//                    once;
//   * employee root  direct foreign-key children only (one level), bounded the
//                    same way;
//   * documented workforce attribution columns (site_member_workforce_links,
//                    workforce_*_links, workforce_source_versions) are counted
//                    through their employee_id column even though they
//                    deliberately carry no employee foreign key;
//   * no text search is ever performed, and soft references without a schema
//                    relation (registry_history, audit_events by entity,
//                    attachments by entity) are documented as limits instead of
//                    being guessed.
import { lookupDataMap } from './data-map.mjs';
import { RepositoryError } from './repository.mjs';
import { retentionPolicy } from './retention.mjs';
import { PgStorage, SqliteStorage } from './storage/index.mjs';

export const SUBJECT_REPORT_FORMAT = 1;
// Bound on the tables listed in one report; the schema keeps every root well
// below it, and the guard fails closed instead of truncating.
export const MAX_REPORT_TABLES = 64;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const quote = identifier => `"${String(identifier).replaceAll('"', '""')}"`;

const PERSONAL_CLASSES = new Set(['personal', 'special']);

export const FIXED_NOTE = 'Read-only counts to support a data-subject request. This report is not legal advice and not identity verification: the controller decides the applicable rights, lawful basis, scope and safeguards for each table. Counts are technical evidence, not a legal assessment.';

export const ATTACHMENTS_NOTE = 'Counts only: storage locators, file names and content digests are never included.';

export const AUDIT_NOTE = 'Plain-text match of audit_events.actor on the resolved user id. Counts only: snapshots and changes are never included.';

export const AUTH_EVENTS_NOTE = 'Counts only: event details, IP addresses and user agents are never included. The window mirrors the retention procedure.';

// The four D12 right categories mapped onto data-map attributes mechanically,
// never as a legal conclusion:
//   export      the map marks the table as account-owned access/portability scope
//   rectify     personal/special rows recomputed from source rows (erasureMode derived)
//   erase       personal/special rows with a mechanical erasure path (erasureMode
//               delete, derived, pseudonymise or retention)
//   restriction personal/special rows frozen as evidence (erasureMode manual or
//               reviewRequired): erasure is a controller decision, so restriction
//               of processing is the intermediate category
export const RIGHT_HINT_NOTES = {
  export: 'the data map marks the table as account-owned access/portability scope',
  rectify: 'personal/special rows recomputed from source rows (erasureMode derived)',
  erase: 'personal/special rows with a mechanical erasure path (erasureMode delete, derived, pseudonymise or retention)',
  restriction: 'personal/special rows frozen as evidence (erasureMode manual or reviewRequired)',
};

export function rightHints(entry) {
  const hints = [];
  if (!entry) return hints;
  if (entry.export) hints.push('export');
  if (PERSONAL_CLASSES.has(entry.dataClass)) {
    if (entry.erasureMode === 'derived') hints.push('rectify');
    if (['delete', 'derived', 'pseudonymise', 'retention'].includes(entry.erasureMode)) hints.push('erase');
    if (entry.erasureMode === 'manual' || entry.reviewRequired) hints.push('restriction');
  }
  return hints;
}

export const USAGE = 'Usage: subject-report.mjs <email|user-id> [--json] | --person <person-id> [--json] | --employee-no <value> [--site <code|id>] [--json]';

export function parseSubjectReportArgs(argv = []) {
  let target = null;
  let person = null;
  let employeeNo = null;
  let site = null;
  let json = false;
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index];
    if (arg === '--json') { json = true; continue; }
    if (arg === '--person' || arg === '--employee-no' || arg === '--site') {
      const value = argv[index + 1];
      if (!value || value.startsWith('-')) {
        throw new RepositoryError(400, `${arg} requires a value.`, 'INVALID_COMMAND');
      }
      index += 1;
      if (arg === '--person') person = value;
      else if (arg === '--employee-no') employeeNo = value;
      else site = value;
      continue;
    }
    if (arg.startsWith('-')) throw new RepositoryError(400, 'Unknown subject-report option.', 'INVALID_COMMAND');
    if (target !== null) throw new RepositoryError(400, 'Supply exactly one selector: a target, --person or --employee-no.', 'INVALID_COMMAND');
    target = arg;
  }
  const selectors = [target !== null, person !== null, employeeNo !== null].filter(Boolean).length;
  if (selectors === 0) throw new RepositoryError(400, USAGE, 'INVALID_COMMAND');
  if (selectors > 1) throw new RepositoryError(400, 'Supply exactly one selector: a target, --person or --employee-no.', 'INVALID_COMMAND');
  if (site !== null && employeeNo === null) {
    throw new RepositoryError(400, '--site can only be combined with --employee-no.', 'INVALID_COMMAND');
  }
  if (target !== null) return { kind: 'user', target, json };
  if (person !== null) return { kind: 'person', person, json };
  return { kind: 'employee', employeeNo, site, json };
}

export function dialectOf(db) {
  if (db instanceof PgStorage) return 'pg';
  if (db instanceof SqliteStorage) return 'sqlite';
  throw new RepositoryError(400, 'The subject report requires a supported database driver.', 'REPORT_DRIVER');
}

// Schema introspection in the shape established by the erasure plan: foreign
// key references per table, read from the engine catalogue. Only references
// are needed; no row content is read.
async function sqliteSchema(executor) {
  const tables = (await executor.all("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'"))
    .map(row => row.name);
  const references = [];
  for (const table of tables) {
    const foreignKeys = await executor.all(`PRAGMA foreign_key_list(${quote(table)})`);
    const grouped = new Map();
    for (const foreignKey of foreignKeys) {
      if (!grouped.has(foreignKey.id)) grouped.set(foreignKey.id, []);
      grouped.get(foreignKey.id).push(foreignKey);
    }
    for (const group of grouped.values()) {
      group.sort((a, b) => a.seq - b.seq);
      references.push({
        child: table,
        childColumns: group.map(foreignKey => foreignKey.from),
        parent: group[0].table,
        parentColumns: group.map(foreignKey => foreignKey.to),
      });
    }
  }
  return { tables: new Set(tables), references };
}

async function pgSchema(executor) {
  const rows = await executor.all(`
    SELECT con.conname AS constraint_name,
           child.relname AS child,
           parent.relname AS parent,
           child_column.attname AS child_column,
           parent_column.attname AS parent_column,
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
  const grouped = new Map();
  for (const row of rows) {
    if (!grouped.has(row.constraint_name)) grouped.set(row.constraint_name, []);
    grouped.get(row.constraint_name).push(row);
  }
  const references = [...grouped.entries()].map(([, group]) => ({
    child: group[0].child,
    childColumns: group.map(row => row.child_column),
    parent: group[0].parent,
    parentColumns: group.map(row => row.parent_column),
  }));
  const tableRows = await executor.all(`
    SELECT table_name.relname AS name
    FROM pg_class table_name
    JOIN pg_namespace schema ON schema.oid = table_name.relnamespace
    WHERE table_name.relkind = 'r' AND schema.oid = current_schema()::regnamespace`);
  return { tables: new Set(tableRows.map(row => row.name)), references };
}

async function readSchema(executor, dialect) {
  return dialect === 'pg' ? pgSchema(executor) : sqliteSchema(executor);
}

// Direct references: one column of the child references one column of the
// parent. Composite constraints are deliberately not traversed.
const singleColumnRefs = (schema, parent) => schema.references.filter(reference =>
  reference.parent === parent && reference.childColumns.length === 1 && reference.parentColumns.length === 1);

const BASE_LIMITS = [
  'Counts are read through declared foreign keys and the documented attribution columns only; no text search is performed and no row content is read.',
  'The report opens the database read-only (no migrations, no writes) and never modifies a table.',
  'Traversal lists each table at most once (direct references, one level), so cycles cannot recur and the table count is bounded.',
];

async function resolveUser(executor, target) {
  const value = typeof target === 'string' ? target.trim() : '';
  const row = UUID.test(value)
    ? await executor.get('SELECT id, email FROM users WHERE id = ?', value.toLowerCase())
    : await executor.get('SELECT id, email FROM users WHERE lower(email) = ?', value.toLowerCase());
  if (!row) throw new RepositoryError(404, 'Subject not found.', 'SUBJECT_NOT_FOUND');
  return row;
}

async function resolvePerson(executor, target) {
  if (!UUID.test(String(target ?? ''))) {
    throw new RepositoryError(400, 'A registry person UUID is required.', 'INVALID_COMMAND');
  }
  const row = await executor.get('SELECT id, site_id FROM registry_people WHERE id = ?', target.toLowerCase());
  if (!row) throw new RepositoryError(404, 'Subject not found.', 'SUBJECT_NOT_FOUND');
  return row;
}

async function resolveSite(executor, value) {
  const row = UUID.test(value)
    ? await executor.get('SELECT id, code FROM sites WHERE id = ?', value.toLowerCase())
    : await executor.get('SELECT id, code FROM sites WHERE code = ?', value);
  if (!row) throw new RepositoryError(404, 'Site not found.', 'SITE_NOT_FOUND');
  return row;
}

async function resolveEmployee(executor, employeeNo, site) {
  const rows = site
    ? await executor.all(`SELECT e.id, e.site_id, s.code AS site_code FROM employees e
        JOIN sites s ON s.id = e.site_id WHERE e.employee_no = ? AND e.site_id = ?`, employeeNo, site.id)
    : await executor.all(`SELECT e.id, e.site_id, s.code AS site_code FROM employees e
        JOIN sites s ON s.id = e.site_id WHERE e.employee_no = ?`, employeeNo);
  if (rows.length === 0) {
    throw new RepositoryError(404, 'No employee found in the requested scope.', 'SUBJECT_NOT_FOUND');
  }
  const sites = new Set(rows.map(row => row.site_id));
  if (!site && sites.size > 1) {
    throw new RepositoryError(409, 'The employee number matches more than one site. Re-run with --site.', 'AMBIGUOUS');
  }
  // UNIQUE (site_id, employee_no) guarantees at most one row per site.
  const row = rows[0];
  return { id: row.id, siteId: row.site_id, siteCode: row.site_code };
}

function tableEntry(table, relation, column, count, { note } = {}) {
  const entry = lookupDataMap(table);
  return {
    table,
    relation,
    column,
    count,
    dataClass: entry?.dataClass ?? null,
    erasureMode: entry?.erasureMode ?? null,
    purposes: entry ? [...entry.purposes] : [],
    hints: rightHints(entry),
    ...(note ? { note } : {}),
  };
}

const countRows = async (executor, sql, ...values) => Number((await executor.get(sql, ...values)).n);

async function reportUser(db, schema, target, { now, authEventsDays }) {
  const account = await resolveUser(db, target);
  const tables = [];
  for (const reference of singleColumnRefs(schema, 'users')) {
    if (reference.child === 'auth_events' && reference.childColumns[0] === 'user_id') continue;
    const column = reference.childColumns[0];
    const count = await countRows(db, `SELECT COUNT(*) AS n FROM ${quote(reference.child)}
      WHERE ${quote(column)} = ?`, account.id);
    if (count === 0) continue;
    tables.push(tableEntry(reference.child, 'user', column, count, {
      note: reference.child === 'attachments' ? ATTACHMENTS_NOTE : undefined,
    }));
  }
  if (schema.tables.has('invitations')) {
    const recipients = await countRows(db, `SELECT COUNT(*) AS n FROM invitations
      WHERE lower(email) = ? AND created_by <> ?`, account.email.toLowerCase(), account.id);
    if (recipients > 0) tables.push(tableEntry('invitations', 'email', 'email', recipients));
  }
  if (schema.tables.has('signup_requests')) {
    const requests = await countRows(db, `SELECT COUNT(*) AS n FROM signup_requests
      WHERE lower(email) = ?`, account.email.toLowerCase());
    if (requests > 0) tables.push(tableEntry('signup_requests', 'email', 'email', requests));
  }
  tables.sort((a, b) => a.table.localeCompare(b.table) || a.column.localeCompare(b.column));
  if (tables.length > MAX_REPORT_TABLES) {
    throw new RepositoryError(409, 'The report exceeds the bounded table count.', 'REPORT_BOUND');
  }
  const auditActorMatches = schema.tables.has('audit_events')
    ? await countRows(db, 'SELECT COUNT(*) AS n FROM audit_events WHERE actor = ?', account.id)
    : 0;
  const cutoff = new Date(new Date(now).getTime() - authEventsDays * 86_400_000).toISOString();
  const authTotal = await countRows(db, 'SELECT COUNT(*) AS n FROM auth_events WHERE user_id = ?', account.id);
  const authWithinWindow = await countRows(db, `SELECT COUNT(*) AS n FROM auth_events
    WHERE user_id = ? AND created_at >= ?`, account.id, cutoff);
  // Same predicates as retention: older than the cutoff, not an unresolved
  // object-deletion record and not held by an open investigation.
  const authPurgeEligible = await countRows(db, `SELECT COUNT(*) AS n FROM auth_events
    WHERE user_id = ? AND created_at < ?
      AND event <> 'account.erasure_objects_pending'
      AND NOT EXISTS (
        SELECT 1 FROM auth_event_investigations i
         WHERE i.auth_event_id = auth_events.id AND i.closed_at IS NULL
      )`, account.id, cutoff);
  return {
    report: 'subject-data-report',
    format: SUBJECT_REPORT_FORMAT,
    generatedAt: new Date(now).toISOString(),
    readOnly: true,
    subject: { kind: 'user', id: account.id },
    tables,
    scope: { tables: tables.length, maxTables: MAX_REPORT_TABLES },
    attachments: {
      rows: tables.find(entry => entry.table === 'attachments' && entry.relation === 'user')?.count ?? 0,
      note: ATTACHMENTS_NOTE,
    },
    audit: { actorMatches: auditActorMatches, note: AUDIT_NOTE },
    authEvents: {
      total: authTotal,
      withinWindow: authWithinWindow,
      purgeEligible: authPurgeEligible,
      windowDays: authEventsDays,
      note: AUTH_EVENTS_NOTE,
    },
    links: null,
    limits: BASE_LIMITS,
    hints: RIGHT_HINT_NOTES,
    note: FIXED_NOTE,
  };
}

// References to a registry parent are composite by design: the rows are
// site-scoped, so the declared constraint pairs (site_id, person_id) with
// (site_id, id). Only those two columns are ever matched; any other shape is
// not traversed.
const personReferences = schema => schema.references.filter(reference =>
  reference.parent === 'registry_people'
  && reference.childColumns.length === reference.parentColumns.length
  && reference.childColumns.every(column => ['site_id', 'person_id'].includes(column))
  && reference.parentColumns.every(column => ['site_id', 'id'].includes(column)));

async function reportPerson(db, schema, target, { now }) {
  const person = await resolvePerson(db, target);
  const tables = [];
  for (const reference of personReferences(schema)) {
    if (reference.child === 'registry_account_links') continue;
    const conditions = reference.childColumns.map(column => `${quote(column)} = ?`).join(' AND ');
    const values = reference.childColumns.map(column => column === 'site_id' ? person.site_id : person.id);
    const count = await countRows(db, `SELECT COUNT(*) AS n FROM ${quote(reference.child)} WHERE ${conditions}`, ...values);
    if (count === 0) continue;
    tables.push(tableEntry(reference.child, 'person', reference.childColumns.join('+'), count));
  }
  tables.sort((a, b) => a.table.localeCompare(b.table) || a.column.localeCompare(b.column));
  if (tables.length > MAX_REPORT_TABLES) {
    throw new RepositoryError(409, 'The report exceeds the bounded table count.', 'REPORT_BOUND');
  }
  const accountLinks = await countRows(db, `SELECT COUNT(*) AS n FROM registry_account_links
    WHERE site_id = ? AND person_id = ?`, person.site_id, person.id);
  const linkedAccounts = await countRows(db, `SELECT COUNT(DISTINCT account_id) AS n FROM registry_account_links
    WHERE site_id = ? AND person_id = ? AND account_id IS NOT NULL`, person.site_id, person.id);
  return {
    report: 'subject-data-report',
    format: SUBJECT_REPORT_FORMAT,
    generatedAt: new Date(now).toISOString(),
    readOnly: true,
    subject: { kind: 'person', id: person.id },
    tables,
    scope: { tables: tables.length, maxTables: MAX_REPORT_TABLES },
    attachments: null,
    audit: null,
    authEvents: null,
    links: { registryAccountLinks: accountLinks, linkedAccounts },
    limits: [...BASE_LIMITS,
      'Registry children are matched through their declared composite key (site_id, person_id); soft references without a declared foreign key (registry_history by collection/record_id, audit_events by entity, attachments by entity) are not traversed.'],
    hints: RIGHT_HINT_NOTES,
    note: FIXED_NOTE,
  };
}

// Documented attribution tables whose employee_id column deliberately has no
// foreign key (a projection import may delete the employee; the UUID is
// provenance that is allowed to dangle). Counted through the documented column
// only, never by matching names or text.
const EMPLOYEE_RELATION_TABLES = [
  'site_member_workforce_links',
  'workforce_person_links',
  'workforce_company_links',
  'workforce_team_links',
  'workforce_source_versions',
];

async function reportEmployee(db, schema, selection, { now }) {
  const site = selection.site ? await resolveSite(db, selection.site) : null;
  const employee = await resolveEmployee(db, selection.employeeNo, site);
  const tables = [];
  for (const reference of singleColumnRefs(schema, 'employees')) {
    const column = reference.childColumns[0];
    const count = await countRows(db, `SELECT COUNT(*) AS n FROM ${quote(reference.child)}
      WHERE ${quote(column)} = ?`, employee.id);
    if (count === 0) continue;
    tables.push(tableEntry(reference.child, 'employee', column, count));
  }
  for (const table of EMPLOYEE_RELATION_TABLES) {
    if (!schema.tables.has(table)) continue;
    const count = await countRows(db, `SELECT COUNT(*) AS n FROM ${quote(table)} WHERE employee_id = ?`, employee.id);
    if (count === 0) continue;
    tables.push(tableEntry(table, 'documented', 'employee_id', count));
  }
  tables.sort((a, b) => a.table.localeCompare(b.table) || a.column.localeCompare(b.column));
  if (tables.length > MAX_REPORT_TABLES) {
    throw new RepositoryError(409, 'The report exceeds the bounded table count.', 'REPORT_BOUND');
  }
  const linkedUsers = await countRows(db, `SELECT COUNT(*) AS n FROM site_member_workforce_links
    WHERE employee_id = ?`, employee.id);
  const linkedPersons = await countRows(db, `SELECT COUNT(DISTINCT person_id) AS n FROM workforce_person_links
    WHERE employee_id = ? AND person_id IS NOT NULL`, employee.id);
  return {
    report: 'subject-data-report',
    format: SUBJECT_REPORT_FORMAT,
    generatedAt: new Date(now).toISOString(),
    readOnly: true,
    subject: { kind: 'employee', id: employee.id, site: { id: employee.siteId, code: employee.siteCode } },
    tables,
    scope: { tables: tables.length, maxTables: MAX_REPORT_TABLES },
    attachments: null,
    audit: null,
    authEvents: null,
    links: { linkedUsers, linkedPersons },
    limits: [...BASE_LIMITS,
      'Workforce attribution tables (site_member_workforce_links, workforce_*_links, workforce_source_versions) deliberately have no foreign key to employees; they are counted through their documented employee_id column only.'],
    hints: RIGHT_HINT_NOTES,
    note: FIXED_NOTE,
  };
}

export async function buildSubjectReport(db, selection, {
  now = new Date(), env = process.env, dialect,
} = {}) {
  const dialectName = dialect ?? dialectOf(db);
  const schema = await readSchema(db, dialectName);
  if (selection.kind === 'person') return reportPerson(db, schema, selection.person, { now });
  if (selection.kind === 'employee') return reportEmployee(db, schema, selection, { now });
  const authEventsDays = retentionPolicy(env).authEventsDays;
  return reportUser(db, schema, selection.target, { now, authEventsDays });
}
