// The ledger stores scalar primary keys as text and composite keys as JSON arrays.
export const compositeKeys = {
  shipment_packages: ['shipment_id', 'package_id'],
  cost_impact_deviations: ['cost_impact_id', 'deviation_id'],
  deviation_links: ['deviation_id', 'entity_type', 'entity_id'],
  deviation_export_rows: ['export_id', 'deviation_id'],
  site_members: ['site_id', 'user_id'],
  asset_positions: ['asset_id', 'valid_from'],
  asset_replacements: ['site_id', 'predecessor_id'],
  quality_ncr_counters: ['site_id'],
  quality_wir_counters: ['site_id'],
};

// Northline rows have normal ledger entries plus ownership entries so the FITT
// reset can exclude them without changing the ledger schema.
export const northlineLedgerPrefix = 'northline:';

// Some tables are global: they carry no site_id, and their rows are not removed
// by scope. `users` is the only one today. It is also the one global table the
// demo classification can see. Northline accounts and every person-created
// account stay out of the ledger; the FITT fixture accounts (the evidence account
// and the five deterministic site owners) are recorded under their deterministic
// ids only. The seed still deletes only the evidence account by that id: the
// owner accounts are usable logins and are always retained. The report keeps
// unrecorded rows visible under an explicit `global-untracked` ownership instead
// of counting them as fixture defects, while a missing ledger entry still
// surfaces as an anomaly on every other table.
export const globalTables = new Set(['users']);
export const ledgerOwnership = table => globalTables.has(table) ? 'global-untracked' : 'ledger';

// A driver that parses a timestamp column returns a Date, and String() would
// record its readable form instead of the ISO instant the row holds.
const recordValue = value => value instanceof Date ? value.toISOString() : String(value);

export function fixtureRecordId(table, row) {
  const columns = compositeKeys[table];
  return columns ? JSON.stringify(columns.map(column => recordValue(row[column]))) : recordValue(row.id);
}

// Entries written before the value above was normalized carry that readable day.
// It names the same instant as the column, so it is translated back before the
// key is compared with the row.
const readableDay = /^\w{3} \w{3} \d{2} \d{4} \d{2}:\d{2}:\d{2} /;

export function recordIdValues(recordId) {
  const values = JSON.parse(recordId);
  if (!Array.isArray(values) || values.some(value => typeof value !== 'string')) {
    throw new Error(`Invalid demo registry key: ${recordId}`);
  }
  return values.map(value => readableDay.test(value) ? new Date(value).toISOString() : value);
}

export async function recordNorthlineFixtures(db, table, rows) {
  if (!rows.length) return;
  const keys = rows.map(row => fixtureRecordId(table, row));
  await db.run(`INSERT INTO demo_seed_records (table_name, record_id)
    VALUES ${keys.map(() => '(?, ?), (?, ?)').join(', ')} ON CONFLICT DO NOTHING`,
  ...keys.flatMap(key => [table, key, northlineLedgerPrefix + table, key]));
}

// `keep` names the shell tables a rebuild retains (a site and its people are not
// rebuilt): their ledger entries must survive the clear, or the next
// classification reports the seed's own shells as rows nobody registered. Both
// the plain and the prefixed form are kept, because the ledger writes a row under
// each.
export async function clearNorthlineFixtures(db, { keep = [] } = {}) {
  const kept = keep.flatMap(table => [table, northlineLedgerPrefix + table]);
  const exclusion = kept.length ? ` AND table_name NOT IN (${kept.map(() => '?').join(', ')})` : '';
  await db.run(`DELETE FROM demo_seed_records AS fixture WHERE EXISTS (
    SELECT 1 FROM demo_seed_records AS owner
    WHERE owner.table_name = ? || fixture.table_name AND owner.record_id = fixture.record_id
  )${exclusion.replace(/table_name/g, 'fixture.table_name')}`, northlineLedgerPrefix, ...kept);
  await db.run(`DELETE FROM demo_seed_records WHERE table_name LIKE ?${exclusion}`,
    northlineLedgerPrefix + '%', ...kept);
}

export function recordFixture(db, table, key) {
  const recordId = Array.isArray(key) ? JSON.stringify(key.map(String)) : String(key);
  return db.run(`INSERT INTO demo_seed_records (table_name, record_id)
    VALUES (?, ?) ON CONFLICT DO NOTHING`, table, recordId);
}

export function keyForRecord(table, recordId) {
  const columns = compositeKeys[table];
  if (!columns) return { where: 'id = ?', values: [recordId] };
  const values = JSON.parse(recordId);
  if (!Array.isArray(values) || values.length !== columns.length || values.some(value => typeof value !== 'string')) {
    throw new Error(`Invalid demo registry key for ${table}: ${recordId}`);
  }
  return { where: columns.map(column => `${column} = ?`).join(' AND '), values };
}

const quote = name => '"' + name.replaceAll('"', '""') + '"';

// Include restrictive and mutating foreign keys so reset can check every dependency.
export async function inboundDemoReferences(db, sqlite) {
  if (sqlite) return db.all(`SELECT 'main' AS child_schema, TRUE AS child_local, child.name AS child_table,
      fk."table" AS parent_table, fk.id AS constraint_id, fk."from" AS child_column,
      COALESCE(fk."to", pk.name) AS parent_column
    FROM main.sqlite_schema child JOIN pragma_foreign_key_list(child.name, 'main') fk
    LEFT JOIN pragma_table_info(fk."table", 'main') pk ON pk.pk = fk.seq + 1
    WHERE child.type = 'table'`);
  return db.all(`SELECT child_ns.nspname AS child_schema, child_ns.nspname = current_schema() AS child_local,
      child.relname AS child_table,
      parent.relname AS parent_table, fk.oid AS constraint_id,
      child_key.attname AS child_column, parent_key.attname AS parent_column
    FROM pg_constraint fk
    JOIN pg_class child ON child.oid = fk.conrelid
    JOIN pg_namespace child_ns ON child_ns.oid = child.relnamespace
    JOIN pg_class parent ON parent.oid = fk.confrelid
    JOIN pg_namespace parent_ns ON parent_ns.oid = parent.relnamespace
    CROSS JOIN LATERAL unnest(fk.conkey, fk.confkey) AS keys(child_attnum, parent_attnum)
    JOIN pg_attribute child_key ON child_key.attrelid = child.oid AND child_key.attnum = keys.child_attnum
    JOIN pg_attribute parent_key ON parent_key.attrelid = parent.oid AND parent_key.attnum = keys.parent_attnum
    WHERE fk.contype = 'f' AND parent_ns.nspname = current_schema()`);
}

export function groupDemoReferences(references) {
  const parents = new Map();
  for (const column of references) {
    if (!parents.has(column.parent_table)) parents.set(column.parent_table, new Map());
    const constraints = parents.get(column.parent_table);
    const key = JSON.stringify([column.child_schema, column.child_table, column.constraint_id]);
    if (!constraints.has(key)) constraints.set(key, []);
    constraints.get(key).push(column);
  }
  return new Map([...parents].map(([table, constraints]) => [table, [...constraints.values()].map(columns => {
    const [{ child_schema: schema, child_table: child, child_local: local }] = columns;
    const join = columns.map(({ child_column, parent_column }) => `child.${quote(child_column)} = parent.${quote(parent_column)}`).join(' AND ');
    return { child, local, qualifiedChild: `${quote(schema)}.${quote(child)}`, join };
  })]));
}

export function referencingParent(reference, table, where) {
  return `EXISTS (SELECT 1 FROM (SELECT * FROM ${quote(table)} WHERE ${where}) parent WHERE ${reference.join})`;
}

export async function referencingTable(db, references, table, where, values) {
  for (const reference of references.get(table) ?? []) {
    if (await db.get(`SELECT 1 FROM ${reference.qualifiedChild} AS child
      WHERE ${referencingParent(reference, table, where)} LIMIT 1`, ...values)) {
      return reference.child;
    }
  }
}

const attachmentTargets = {
  deviations: 'deviation',
  diary: 'diary',
  hse_events: 'hse_event',
  hse_inspections: 'hse_inspection',
  tasks: 'task',
};
const deviationLinkTargets = {
  diary: 'diary',
  site_progress_items: 'site_progress_item',
  tasks: 'task',
  work_days: 'work_day',
};

export async function referencingOperationalLink(db, table, id) {
  for (const [relation, targets] of [['attachments', attachmentTargets], ['deviation_links', deviationLinkTargets]]) {
    const entityType = targets[table];
    if (entityType && await db.get(`SELECT 1 FROM ${relation} WHERE entity_type = ? AND entity_id = ? LIMIT 1`, entityType, id)) {
      return relation;
    }
  }
}
