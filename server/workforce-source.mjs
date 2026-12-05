import { createHash, randomUUID } from 'node:crypto';

// The source namespace qualifies the employee number outside the replaceable
// projection. It is part of the reconciliation key and is never inferred from
// a free-text company or crew label.
export const WORKFORCE_SOURCE_NAMESPACE = 'planning-workbook';

// Only identity and operational labels take part in the revision. HR dates,
// qualification, contacts and health data never enter the bridge ledger.
export function sourceRevision(row) {
  return createHash('sha256').update(JSON.stringify([
    row.employee_no ?? null,
    row.source_entity_key_id ?? null,
    row.first_name ?? null,
    row.last_name ?? null,
    row.company ?? null,
    row.team ?? null,
  ])).digest('hex');
}

function employeeIdOf(row) {
  return row.employee_id ?? row.id ?? null;
}

// Append a revision only when the observed operational identity changes. A
// complete import (typed HR promotion replaces the projection) closes the
// revisions of employees absent from the new snapshot as disappeared instead
// of deleting provenance. The generic workbook import never deletes rows, so
// it records additions and changes with complete = false.
export async function recordWorkforceSourceVersions(tx, {
  siteId, rows, kind, ref = null, complete = false, at = new Date().toISOString(),
}) {
  if (!['workbook', 'promotion'].includes(kind)) throw new Error('Unknown workforce import kind.');
  const seen = new Set();
  for (const row of rows) {
    const employeeId = employeeIdOf(row);
    if (!employeeId || typeof row.employee_no !== 'string' || !row.employee_no) continue;
    seen.add(employeeId);
    const revision = sourceRevision(row);
    const open = await tx.get(`SELECT id, source_revision FROM workforce_source_versions
      WHERE site_id = ? AND employee_id = ? AND closed_at IS NULL`, siteId, employeeId);
    if (open?.source_revision === revision) continue;
    if (open) {
      await tx.run(`UPDATE workforce_source_versions SET closed_at = ?, close_reason = 'superseded'
        WHERE id = ?`, at, open.id);
    }
    await tx.run(`INSERT INTO workforce_source_versions
      (id, site_id, employee_id, source_namespace, source_employee_no, source_entity_key_id, source_revision,
        import_kind, import_ref, first_name, last_name, company, team, observed_at, closed_at, close_reason)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL)`,
    randomUUID(), siteId, employeeId, WORKFORCE_SOURCE_NAMESPACE, row.employee_no,
    row.source_entity_key_id ?? null, revision, kind, ref,
    row.first_name ?? null, row.last_name ?? null, row.company ?? null, row.team ?? null, at);
  }
  if (complete) {
    const open = await tx.all(`SELECT id, employee_id FROM workforce_source_versions
      WHERE site_id = ? AND closed_at IS NULL`, siteId);
    for (const row of open) {
      if (seen.has(row.employee_id)) continue;
      await tx.run(`UPDATE workforce_source_versions SET closed_at = ?, close_reason = 'disappeared'
        WHERE id = ?`, at, row.id);
    }
  }
  return seen.size;
}

export async function latestSourceVersion(tx, siteId, employeeId) {
  return await tx.get(`SELECT * FROM workforce_source_versions
    WHERE site_id = ? AND employee_id = ?
    ORDER BY observed_at DESC, id DESC LIMIT 1`, siteId, employeeId);
}
