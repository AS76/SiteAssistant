import { createHash } from 'node:crypto';
import { demoDatabaseIsSqlite, requireDemoAppEnv, requireDemoDatabase } from './demo-seed-environment.mjs';
import { fixtureRecordId, inboundDemoReferences, ledgerOwnership, northlineLedgerPrefix } from './demo-seed-registry.mjs';

export const logisticsTables = [
  'purchase_orders', 'purchase_order_items', 'packages', 'package_items',
  'shipments', 'shipment_packages', 'shipment_receipts',
];

// Site ownership for tables without their own site_id. Other foreign keys
// still appear in the report. For example, a shipment link also points to a package.
const indirectSite = {
  purchase_order_items: ['purchase_orders', 'purchase_order_id'],
  package_items: ['packages', 'package_id'],
  shipment_packages: ['shipments', 'shipment_id'],
  shipment_receipts: ['shipments', 'shipment_id'],
  deviation_links: ['deviations', 'deviation_id'],
  cost_impact_deviations: ['cost_impacts', 'cost_impact_id'],
  deviation_export_rows: ['deviation_exports', 'export_id'],
  progress_type_steps: ['progress_types', 'progress_type_id'],
  site_progress_item_steps: ['site_progress_items', 'site_progress_item_id'],
  employee_certifications: ['employees', 'employee_id'],
  hse_inspection_items: ['hse_inspections', 'inspection_id'],
  task_events: ['tasks', 'task_id'],
  handover_dossier_revisions: ['handover_dossiers', 'dossier_id'],
  handover_revision_refs: ['handover_dossier_revisions', 'revision_id'],
};

// The first set describes record timestamps. The second describes business
// dates, which can legitimately lie beyond the observation cutoff.
const clockFields = ['created_at', 'updated_at', 'recorded_at', 'at'];
const dateFields = ['ordered_on', 'shipped_on', 'expected_on', 'arrived_on', 'closed_at',
  'execution_started_on', 'completed_on', 'not_relevant_on', 'operational_date', 'due_date',
  'start_date', 'end_date', 'export_date', 'performed_on', 'occurred_on', 'issued_on', 'expires_on'];
const keyFields = ['po_no', 'line_no', 'package_no', 'shipment_no', 'quantity_packed', 'quantity_received',
  'wbs_code', 'deviation_no', 'event_no', 'item_code', 'code', 'position', 'status', 'from_status',
  'to_status', 'action', 'shift', 'entity_type'];

const sha256 = value => createHash('sha256').update(value).digest('hex');
const reference = (table, row) => sha256(JSON.stringify([table, fixtureRecordId(table, row)]));
const quote = name => '"' + name.replaceAll('"', '""') + '"';
const value = field => field instanceof Date ? field.toISOString() : field;
const selected = (row, fields) => Object.fromEntries(fields.filter(field => field in row)
  .map(field => [field, value(row[field])]));

function siteJoins(table, alias, depth = 0) {
  if (!indirectSite[table]) return `JOIN sites AS scope_site ON scope_site.id = ${alias}.site_id`;
  const [parent, column] = indirectSite[table];
  const next = `scope_parent_${depth}`;
  return `JOIN ${parent} AS ${next} ON ${next}.id = ${alias}.${column} ${siteJoins(parent, next, depth + 1)}`;
}

async function readFixtureRows(db, tables, { siteCodes, fixtureUsers = [] } = {}) {
  const ledger = new Map();
  const ledgerTables = tables.flatMap(table => [table, northlineLedgerPrefix + table]);
  for (const { table_name, record_id } of await db.all(`SELECT table_name, record_id FROM demo_seed_records
    WHERE table_name IN (${ledgerTables.map(() => '?').join(', ')})`, ...ledgerTables)) {
    if (!ledger.has(table_name)) ledger.set(table_name, new Set());
    ledger.get(table_name).add(record_id);
  }
  const rows = new Map();
  for (const table of tables) {
    let sql;
    let args = siteCodes ?? [];
    if (table === 'users') {
      sql = `SELECT candidate.id, candidate.created_at, NULL AS reconciliation_site
        FROM users AS candidate WHERE EXISTS (
          SELECT 1 FROM site_members m JOIN sites s ON s.id = m.site_id
          WHERE m.user_id = candidate.id AND s.demo_sandbox = TRUE
        )`;
      if (fixtureUsers.length) sql += ` OR candidate.id IN (${fixtureUsers.map(() => '?').join(', ')})`;
      args = fixtureUsers;
    } else {
      const from = table === 'sites' ? 'sites AS scope_site' : `${quote(table)} AS candidate ${siteJoins(table, 'candidate')}`;
      const alias = table === 'sites' ? 'scope_site' : 'candidate';
      sql = `SELECT ${alias}.*, scope_site.code AS reconciliation_site FROM ${from} WHERE scope_site.demo_sandbox = TRUE`;
      if (siteCodes) sql += ` AND scope_site.code IN (${siteCodes.map(() => '?').join(', ')})`;
    }
    rows.set(table, await db.all(sql, ...args));
  }
  return { rows, ledger };
}

export async function requireReconciledNorthlineLogistics(db, siteCodes) {
  const { rows, ledger } = await readFixtureRows(db, logisticsTables, { siteCodes });
  const gaps = [...rows].map(([table, entries]) => [table,
    entries.filter(row => !ledger.get(table)?.has(fixtureRecordId(table, row))).length])
    .filter(([, count]) => count > 0);
  if (gaps.length) {
    throw new Error(`Demo reset blocked: unregistered Northline logistics rows (${gaps.map(([table, count]) =>
      `${table}: ${count}`).join(', ')}). Run --classify-unregistered and reconcile the rows before retrying.`);
  }
}

function indexRows(rows) {
  const index = new Map([...rows].map(([table, entries]) =>
    [table, new Map(entries.map(row => [fixtureRecordId(table, row), row]))]));
  return (table, id) => index.get(table)?.get(String(id));
}

function matchKey(table, row, lookup) {
  if (table === 'task_events') return [row.task_id, value(row.at), row.action ?? null, row.from_status, row.to_status];
  if (!logisticsTables.includes(table)) return [fixtureRecordId(table, row)];
  const order = lookup('purchase_orders', row.purchase_order_id);
  const line = lookup('purchase_order_items', row.purchase_order_item_id);
  const lineOrder = lookup('purchase_orders', line?.purchase_order_id);
  const pack = lookup('packages', row.package_id);
  const packOrder = lookup('purchase_orders', pack?.purchase_order_id);
  const shipment = lookup('shipments', row.shipment_id);
  const siteOf = entry => entry?.reconciliation_site ?? lookup('sites', entry?.site_id)?.code;
  const site = siteOf(row) ?? siteOf(shipment ?? pack ?? order);
  const sameSite = (...entries) => site && entries.every(entry => siteOf(entry) === site);
  switch (table) {
    case 'purchase_orders': return site && [site, row.po_no];
    case 'purchase_order_items': return sameSite(order) && [site, order.po_no, row.line_no];
    case 'packages': return sameSite(order) && [site, order.po_no, row.package_no];
    case 'package_items': return sameSite(pack, packOrder, lineOrder) && packOrder.id === lineOrder.id &&
      [site, packOrder.po_no, pack.package_no, line.line_no];
    case 'shipments': return site && [site, row.shipment_no];
    case 'shipment_packages': return sameSite(shipment, pack, packOrder) &&
      [site, shipment.shipment_no, packOrder.po_no, pack.package_no];
    case 'shipment_receipts': return sameSite(shipment, lineOrder) &&
      [site, shipment.shipment_no, lineOrder.po_no, line.line_no, Number(row.quantity_received), value(row.created_at)];
  }
}

function fixtureKeys(rows) {
  const lookup = indexRows(rows);
  return new Map([...rows].map(([table, entries]) => [table, new Set(entries
    .map(row => matchKey(table, row, lookup)).filter(Boolean).map(key => JSON.stringify(key)))]));
}

function addReferences(rows, columns, nodes) {
  const local = columns.filter(column => column.child_local && rows.has(column.child_table) && rows.has(column.parent_table));
  for (const keys of Map.groupBy(local, column =>
    JSON.stringify([column.child_schema, column.child_table, column.parent_table, column.constraint_id])).values()) {
    const [{ child_table: child, parent_table: parent }] = keys;
    const tuple = (row, field) => {
      const parts = keys.map(column => row[column[field]]);
      return parts.every(part => part != null) ? JSON.stringify(parts.map(String)) : null;
    };
    const parents = new Map(rows.get(parent).map(row => [tuple(row, 'parent_column'), nodes.get(row)]));
    for (const row of rows.get(child)) {
      const key = tuple(row, 'child_column');
      if (key === null) continue;
      const source = nodes.get(row);
      const target = parents.get(key);
      if (!target) {
        source.outsideScope.add(parent);
        continue;
      }
      if (source === target) continue;
      source.links.add(target);
      target.links.add(source);
    }
  }
}

// Keep registered reference data visible on an edge without joining every
// row on a site through its site shell, user or other shared fixture anchors.
function assignBlocks(nodes) {
  for (const first of nodes.values()) {
    if (first.registered || first.block) continue;
    const component = new Set([first]);
    for (const node of component) {
      if (['sites', 'users'].includes(node.table)) continue;
      for (const next of node.links) {
        if (next.site !== node.site || ['sites', 'users'].includes(next.table)) continue;
        if ((!node.registered && !next.registered) ||
            (logisticsTables.includes(node.table) && logisticsTables.includes(next.table))) {
          component.add(next);
        }
      }
    }
    const block = [...component].filter(node => !node.registered).map(node => node.ref).sort()[0];
    for (const node of component) {
      if (!node.registered) node.block = block;
    }
  }
}

const cutoff = '2026-11-20';

function clockEvidence(row, fixtureClocks) {
  const result = {};
  for (const [field, timestamp] of Object.entries(selected(row, clockFields))) {
    if (timestamp == null) result[field] = { value: null, evidence: 'unavailable' };
    else if (fixtureClocks.has(timestamp)) result[field] = { value: timestamp, evidence: 'matches-fixture-clock' };
    else if (/^\d{4}-\d{2}-\d{2}[T ]/.test(timestamp) && timestamp.slice(0, 10) > cutoff) {
      result[field] = { value: timestamp, evidence: 'after-review-cutoff' };
    } else result[field] = { value: timestamp, evidence: 'unmatched-clock' };
  }
  return result;
}

export async function classifyFixtureRows(db, { tables, fitt, fittIds, northline, fixedClock, matchFittEvidence }) {
  requireDemoAppEnv();
  const sqlite = await demoDatabaseIsSqlite(db);
  return db.transaction(async tx => {
    if (!sqlite) await tx.exec('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY');
    await requireDemoDatabase(tx, { readOnly: true });
    const fixtureUsers = [...(fittIds.get('users') ?? []), ...northline.get('users').map(row => row.id)];
    const { rows, ledger } = await readFixtureRows(tx, tables, { fixtureUsers });
    const lookup = indexRows(rows);
    const fittDeterministicKeys = new Map([...fittIds].map(([table, ids]) => [table, new Set(ids)]));
    const fittKeys = fixtureKeys(fitt);
    const northlineKeys = fixtureKeys(northline);
    const extraFittMatches = await matchFittEvidence(tx, rows);
    const nodes = new Map([...rows].flatMap(([table, entries]) => entries.map(row => {
      const id = fixtureRecordId(table, row);
      return [row, { table, site: row.reconciliation_site, ref: reference(table, row),
        registered: ledger.get(table)?.has(id) ?? false,
        northlineMarker: ledger.get(northlineLedgerPrefix + table)?.has(id) ?? false,
        links: new Set(), outsideScope: new Set() }];
    })));
    addReferences(rows, await inboundDemoReferences(tx, sqlite), nodes);
    assignBlocks(nodes);

    const fixtureClocks = new Set([fixedClock]);
    for (const dataset of [fitt, northline]) {
      for (const entries of dataset.values()) {
        for (const entry of entries) for (const timestamp of Object.values(selected(entry, clockFields))) fixtureClocks.add(timestamp);
      }
    }
    const groups = [];
    for (const [table, entries] of rows) {
      const unregistered = [];
      for (const row of entries) {
        const node = nodes.get(row);
        if (node.registered) continue;
        const key = matchKey(table, row, lookup);
        const encoded = key && JSON.stringify(key);
        const deterministic = !logisticsTables.includes(table) && fittDeterministicKeys.get(table)?.has(fixtureRecordId(table, row));
        const matches = [];
        if (fittKeys.get(table)?.has(encoded) || deterministic || extraFittMatches.has(row)) matches.push('FITT');
        if (northlineKeys.get(table)?.has(encoded)) matches.push('Northline');
        const links = [...node.links].map(({ table, ref, registered }) => ({ table, ref, registered }))
          .sort((a, b) => a.ref < b.ref ? -1 : 1);
        unregistered.push({ ref: node.ref, site: node.site,
          origin: matches.length ? 'legacy-seed' : 'undetermined',
          reason: matches.length ? 'current fixture key match' : 'no current fixture key match (app or removed fixture)',
          matches, northlineMarkerOnly: node.northlineMarker,
          fingerprint: {
            businessKey: logisticsTables.includes(table) && key ? key : null,
            values: selected(row, keyFields),
            clock: clockEvidence(row, fixtureClocks), dates: selected(row, dateFields),
          },
          block: node.block, links, outsideScopeParents: [...node.outsideScope].sort() });
      }
      unregistered.sort((a, b) => a.ref < b.ref ? -1 : 1);
      // A global table has no site scope and its rows are not owned through the
      // ledger (see `globalTables`). Its rows stay in the report, because the
      // operator must still see who is in the demo, but they are not fixture
      // defects: only a `ledger` table can report an anomaly. Every row of a
      // ledger table that is missing an entry is still one.
      const ownership = ledgerOwnership(table);
      groups.push({ table, ownership, count: unregistered.length,
        anomalyCount: ownership === 'ledger' ? unregistered.length : 0, rows: unregistered });
    }
    return { readOnly: true, reviewCutoff: cutoff, tables: groups };
  });
}

export function formatClassification(report) {
  const header = ['table', 'ownership', 'site', 'origin', 'record reference', 'FK block', 'logistics key'];
  const lines = report.tables.flatMap(({ table, ownership, rows }) => rows.map(row =>
    [table, ownership ?? 'ledger', row.site == null ? '(global)' : JSON.stringify(row.site), row.origin, row.ref.slice(0, 12),
      row.block.slice(0, 12), row.fingerprint.businessKey ? JSON.stringify(row.fingerprint.businessKey) : '']));
  const widths = header.map((label, index) => lines.reduce((width, line) => Math.max(width, line[index].length), label.length));
  const table = [header, widths.map(width => '-'.repeat(width)), ...lines]
    .map(line => line.map((cell, index) => cell.padEnd(widths[index])).join(' | '));
  return [JSON.stringify(report, null, 2), '', ...table].join('\n');
}
