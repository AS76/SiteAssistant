import { requireModule } from './module-access.mjs';
import { memberProgressPerimeter, progressPerimeterClause } from './progress-perimeter.mjs';
import { EDIT_ROLES, RepositoryError, getSite, requireRole } from './repository.mjs';
import { sourceTimestamp, stableId } from './wbs.mjs';

const fail = (status, message, code) => { throw new RepositoryError(status, message, code); };
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const fields = ['description', 'plc_area', 'section', 'progress_pct', 'planned_progress_pct',
  'delta_progress_source', 'assigned_to', 'planned_start', 'planned_finish', 'actual_start',
  'expected_delay', 'has_files', 'has_notes', 'has_deviations'];
const dateFields = ['planned_start', 'planned_finish', 'actual_start'];
const booleanFields = ['has_files', 'has_notes', 'has_deviations'];
// Effective progress: computed when the item has a progress type, imported otherwise (no cycle with progress-types.mjs).
const effectiveProgress = (row, aggregate) => {
  const computed = row.progress_type_id != null;
  return { progress_pct: computed ? (aggregate == null ? 0 : Number(aggregate))
    : row.progress_pct == null ? null : Number(row.progress_pct),
  progress_pct_source: computed ? 'computed' : 'imported' };
};
// SQL fragment for queries whose site_progress_items alias is s.
export const effectiveProgressSql = `CASE WHEN s.progress_type_id IS NULL THEN s.progress_pct ELSE COALESCE((
  SELECT SUM(ps.weight * st.percent * 1.0)
  FROM site_progress_item_steps st JOIN progress_type_steps ps ON ps.id = st.progress_type_step_id
  WHERE st.site_progress_item_id = s.id AND ps.progress_type_id = s.progress_type_id
) / NULLIF((SELECT SUM(ps2.weight) FROM progress_type_steps ps2
  WHERE ps2.progress_type_id = s.progress_type_id), 0), 0) END`;

const verificationCounts = `COALESCE(v.open_verifications, 0) AS open_verifications,
  COALESCE(v.verification_open_tasks, 0) AS verification_open_tasks`;
// Keep the legacy acceptance count while deriving the conflict from task status only.
const verificationJoin = `LEFT JOIN (
  SELECT site_id, wbs_id, COUNT(*) AS open_verifications,
    COUNT(*) FILTER (WHERE status = 'to_verify') AS verification_open_tasks
  FROM tasks
  WHERE wbs_id IS NOT NULL AND (status = 'to_verify' OR acceptance_state = 'declared')
  GROUP BY site_id, wbs_id
) v ON v.site_id = s.site_id AND v.wbs_id = s.wbs_id`;
// The denominator includes every step, so an unrecorded step counts as zero.
const computedProgress = `CASE WHEN s.progress_type_id IS NOT NULL THEN
  (SELECT COALESCE(SUM(ps.weight * st.percent * 1.0), 0) FROM site_progress_item_steps st
    JOIN progress_type_steps ps ON ps.id = st.progress_type_step_id WHERE st.site_progress_item_id = s.id)
  / (SELECT SUM(ps2.weight) FROM progress_type_steps ps2 WHERE ps2.progress_type_id = s.progress_type_id)
  END AS progress_pct_computed`;

function publicItem({ progress_pct_computed, ...row }) {
  const progress = effectiveProgress(row, progress_pct_computed);
  const openTasks = Number(row.verification_open_tasks);
  return { ...row, ...progress, open_verifications: Number(row.open_verifications),
    verification_open_tasks: openTasks, verification_conflict: progress.progress_pct === 100 && openTasks > 0,
    planned_hours: row.planned_hours == null ? null : Number(row.planned_hours), ...Object.fromEntries(booleanFields.map(field =>
      [field, row[field] == null ? null : Boolean(row[field])])) };
}

function validId(value, field) {
  if (typeof value !== 'string' || !uuid.test(value)) fail(400, `${field} must be a UUID.`, 'VALIDATION_ERROR');
  return value.toLowerCase();
}

async function siteProgressFilters(db, { siteId: input, wbsId, includeDescendants = false, own = false }, user) {
  const site = validId(input, 'site_id'), clauses = ['s.site_id = ?'], values = [site];
  if (includeDescendants && wbsId == null) fail(400, 'include_descendants requires wbs_id.', 'VALIDATION_ERROR');
  if (wbsId != null) {
    const node = validId(wbsId, 'wbs_id');
    if (includeDescendants) {
      clauses.push(`s.wbs_id IN (WITH RECURSIVE subtree(id, site_id) AS (
        SELECT id, site_id FROM project_structure WHERE id = ? AND site_id = ?
        UNION
        SELECT p.id, p.site_id FROM project_structure p
        LEFT JOIN wbs_node_overrides o ON o.wbs_id = p.id AND o.site_id = p.site_id
        JOIN subtree parent ON parent.site_id = p.site_id
          AND parent.id = CASE WHEN o.parent_set THEN o.parent_id ELSE p.parent_id END
      ) SELECT id FROM subtree)`);
      values.push(node, site);
    } else {
      clauses.push('s.wbs_id = ?');
      values.push(node);
    }
  }
  await getSite(db, site);
  // "Own activities" is one more conjunct on the same WHERE, so the site and WBS
  // filters keep applying and no second query is needed. An unlinked member gets
  // a clause that selects nothing: fail-closed, not "the whole site".
  if (own) {
    if (!user?.id) fail(401, 'Authentication required.', 'UNAUTHENTICATED');
    const perimeter = await memberProgressPerimeter(db, site, user.id);
    const fragment = progressPerimeterClause(perimeter.teamId);
    clauses.push(fragment.sql);
    values.push(...fragment.values);
  }
  return { where: clauses.join(' AND '), values };
}

export async function countSiteProgress(db, filters = {}, user) {
  const { where, values } = await siteProgressFilters(db, filters, user);
  return Number((await db.get(`SELECT COUNT(*) AS total FROM site_progress_items s WHERE ${where}`, ...values)).total);
}

export async function listSiteProgress(db, { limit = 50, offset = 0, ...filters } = {}, user) {
  const { where, values } = await siteProgressFilters(db, filters, user);
  // List and detail expose the same aggregates so the UI never needs a second request.
  return (await db.all(`SELECT s.*, ps.wbs_code AS wbs_code, ps.description AS wbs_description,
      COALESCE(b.booked_hours, 0) AS booked_hours,
      ${computedProgress}, ${verificationCounts}
    FROM site_progress_items s
    LEFT JOIN project_structure ps ON ps.id = s.wbs_id
    LEFT JOIN (
      SELECT site_progress_item_id, SUM(hours) AS booked_hours FROM time_bookings GROUP BY site_progress_item_id
    ) b ON b.site_progress_item_id = s.id
    ${verificationJoin}
    WHERE ${where}
    ORDER BY s.section, s.plc_area, s.source_row, s.id LIMIT ? OFFSET ?`, ...values, limit, offset))
    .map(row => ({ ...publicItem(row), booked_hours: Number(row.booked_hours) }));
}

export async function getSiteProgressItem(db, id) {
  const row = typeof id === 'string' && uuid.test(id)
    ? await db.get(`SELECT s.*, ps.wbs_code AS wbs_code, ps.description AS wbs_description,
          ${computedProgress}, ${verificationCounts}
        FROM site_progress_items s LEFT JOIN project_structure ps ON ps.id = s.wbs_id
        ${verificationJoin}
        WHERE s.id = ?`, id.toLowerCase()) : null;
  if (!row) fail(404, 'Site progress item not found.', 'SITE_PROGRESS_ITEM_NOT_FOUND');
  const steps = row.progress_type_id == null ? [] : (await db.all(`SELECT ps.id, ps.code, ps.description, ps.position,
      ps.weight, st.percent FROM progress_type_steps ps
      LEFT JOIN site_progress_item_steps st ON st.progress_type_step_id = ps.id AND st.site_progress_item_id = ?
      WHERE ps.progress_type_id = ? ORDER BY ps.position`, row.id, row.progress_type_id)).map(step => ({
    ...step, weight: Number(step.weight), percent: step.percent == null ? null : Number(step.percent) }));
  return { ...publicItem(row), steps };
}

export async function updateSiteProgressItem(db, id, input, user) {
  if (!user?.id) fail(401, 'Authentication required.', 'UNAUTHENTICATED');
  return db.transaction(async tx => {
    const item = await getSiteProgressItem(tx, id);
    await requireRole(tx, item.site_id, user, EDIT_ROLES);
    await requireModule(tx, item.site_id, user, 'progress');
    if (!input || typeof input !== 'object' || Array.isArray(input)
      || Object.keys(input).length !== 1 || !Object.hasOwn(input, 'planned_hours')) {
      fail(400, 'Only planned_hours can be updated.', 'VALIDATION_ERROR');
    }
    const hours = input.planned_hours;
    if (hours !== null && (typeof hours !== 'number' || !Number.isFinite(hours) || hours < 0 || hours > 1e6)) {
      fail(400, 'planned_hours must be null or a number between 0 and 1000000.', 'VALIDATION_ERROR');
    }
    await tx.run('UPDATE site_progress_items SET planned_hours = ? WHERE id = ?', hours, item.id);
    return getSiteProgressItem(tx, item.id);
  });
}

export async function importSiteProgress(db, inputSite, user) {
  if (!user?.id) fail(401, 'Authentication required.', 'UNAUTHENTICATED');
  const site = validId(inputSite, 'site_id');
  return db.transaction(async tx => {
    await requireRole(tx, site, user, ['owner']);
    await requireModule(tx, site, user, 'progress');
    // Serialize promotions for this site on both storage drivers.
    await tx.run('UPDATE sites SET id = id WHERE id = ?', site);
    const config = await tx.get('SELECT * FROM site_progress_import_sources WHERE site_id = ?', site);
    if (!config) fail(409, 'Configure an explicit source scope and completed import run for this site.', 'SITE_PROGRESS_SOURCE_NOT_CONFIGURED');
    let run, rows;
    try {
      run = await tx.get(`SELECT r.id, r.scope_id, r.source_timezone, rb.batch_id, b.expected_rows
        FROM ingest.import_runs r JOIN ingest.run_batches rb ON rb.run_id = r.id AND rb.scope_id = r.scope_id
        JOIN ingest.import_batches b ON b.id = rb.batch_id AND b.scope_id = rb.scope_id AND b.family = rb.family
        WHERE r.id = ? AND r.scope_id = ? AND r.status = 'ready' AND r.completeness_verified = TRUE
          AND rb.family = 'site_progress_items' AND b.status = 'typed'`, config.run_id, config.scope_id);
      if (!run) fail(409, 'A complete ready run with a typed Site Progress batch is required.', 'SITE_PROGRESS_RUN_NOT_READY');
      // Cast before decoding: source wall times must never become host-local Date objects.
      rows = await tx.all(`SELECT ${fields.map(field => dateFields.includes(field)
        ? `CAST(s.${field} AS TEXT) AS ${field}`
        : field === 'expected_delay' ? 's.expected_delay_raw AS expected_delay' : `s.${field}`).join(', ')},
        s._source_row AS source_row, e.id AS source_entity_key_id, e.identity_state
        FROM source_snapshot.site_progress_items s LEFT JOIN ingest.entity_keys e
          ON e.scope_id = s._scope_id AND e.family = 'site_progress_items' AND e.external_key = s._identity_key
        WHERE s._batch_id = ? AND s._scope_id = ? ORDER BY s._source_row`, run.batch_id, run.scope_id);
    } catch (error) {
      if (['42P01', '3F000'].includes(error.code) || /no such table/.test(error.message)) {
        fail(409, 'Site Progress ingestion schemas are not available.', 'SITE_PROGRESS_SOURCE_UNAVAILABLE');
      }
      throw error;
    }
    if (rows.length !== Number(run.expected_rows)) fail(409, 'Snapshot row count differs from the typed batch.', 'SITE_PROGRESS_INCOMPLETE_SNAPSHOT');
    if (config.promoted_run_id === run.id && config.promoted_batch_id === run.batch_id) {
      return { imported: 0, unresolved: 0, unchanged: true, run_id: run.id };
    }
    const nodes = await tx.all('SELECT id, plc_area, section FROM project_structure WHERE site_id = ? AND is_synthetic = FALSE', site);
    for (const row of rows) {
      // BIGINT source rows may be decoded as strings by PostgreSQL drivers.
      row.source_row = Number(row.source_row);
      row.id = stableId(site, run.scope_id, row.source_row);
      if (!['observed', 'manual'].includes(row.identity_state)) row.source_entity_key_id = null;
      // Match every supplied dimension within this site, excluding synthetic nodes.
      // No dimensions, no match, or multiple candidates never imply a WBS link.
      const candidates = row.plc_area == null && row.section == null ? [] : nodes.filter(node =>
        (row.plc_area == null || node.plc_area === row.plc_area) &&
        (row.section == null || node.section === row.section));
      row.wbs_id = candidates.length === 1 ? candidates[0].id : null;
      for (const field of dateFields) row[field] = sourceTimestamp(row[field], run.source_timezone);
    }
    const at = new Date().toISOString();
    const existing = await tx.all('SELECT id FROM site_progress_items WHERE site_id = ?', site);
    // Rebuild the projection atomically, retaining IDs/created_at of surviving rows.
    await tx.run('UPDATE site_progress_items SET wbs_id = NULL WHERE site_id = ?', site);
    const ids = new Set(rows.map(row => row.id));
    const removals = existing.filter(row => !ids.has(row.id));
    // Fail-closed: linked evidence is never removed silently or by cascade.
    for (let offset = 0; offset < removals.length; offset += 500) {
      const chunk = removals.slice(offset, offset + 500);
      const booked = await tx.all(`SELECT DISTINCT site_progress_item_id FROM time_bookings
        WHERE site_progress_item_id IN (${chunk.map(() => '?').join(', ')})`, ...chunk.map(row => row.id));
      if (booked.length) fail(409, `Cannot remove ${booked.length} Site Progress item(s) with active time bookings. Delete the bookings first.`, 'SITE_PROGRESS_ITEM_HAS_BOOKINGS');
      const linked = await tx.all(`SELECT DISTINCT site_progress_item_id FROM itp_points
        WHERE site_progress_item_id IN (${chunk.map(() => '?').join(', ')})`, ...chunk.map(row => row.id));
      if (linked.length) fail(409, 'Cannot remove a Site Progress item referenced by an ITP hold point.', 'SITE_PROGRESS_ITEM_HAS_ITP_HOLD');
    }
    for (const row of removals) {
      try {
        await tx.run('DELETE FROM site_progress_items WHERE id = ? AND site_id = ?', row.id, site);
      } catch (error) {
        // A linked row created after the checks still fails closed. PostgreSQL
        // names the ITP constraint; SQLite reports the generic FK error, so the
        // same transaction can identify the reference there.
        const itpFk = error.constraint === 'itp_points_site_progress_item_fk' ||
          (/FOREIGN KEY constraint failed/i.test(error.message || '') && await tx.get(
            'SELECT id FROM itp_points WHERE site_progress_item_id = ? LIMIT 1', row.id));
        if (itpFk) {
          fail(409, 'Cannot remove a Site Progress item referenced by an ITP hold point.', 'SITE_PROGRESS_ITEM_HAS_ITP_HOLD');
        }
        if (error.code === '23503' || /FOREIGN KEY constraint failed/i.test(error.message || '')) {
          fail(409, 'Cannot remove a Site Progress item with active time bookings. Delete the bookings first.', 'SITE_PROGRESS_ITEM_HAS_BOOKINGS');
        }
        throw error;
      }
    }
    const columns = ['site_id', 'wbs_id', ...fields, 'source_row', 'source_entity_key_id'];
    const placeholders = columns.map(column => booleanFields.includes(column)
      ? "CASE ? WHEN 'true' THEN TRUE WHEN 'false' THEN FALSE ELSE NULL END" : '?');
    for (const row of rows) {
      // CASE yields native SQL booleans; SQLite cannot bind JavaScript booleans directly.
      const values = columns.map(column => column === 'site_id' ? site
        : booleanFields.includes(column) && row[column] != null ? String(Boolean(row[column])) : row[column] ?? null);
      await tx.run(`INSERT INTO site_progress_items (id, ${columns.join(', ')}, created_at)
        VALUES (?, ${placeholders.join(', ')}, ?)
        ON CONFLICT (id) DO UPDATE SET ${columns.map(column => `${column} = excluded.${column}`).join(', ')}`,
      row.id, ...values, at);
    }
    await tx.run('UPDATE site_progress_import_sources SET promoted_run_id = ?, promoted_batch_id = ?, promoted_at = ? WHERE site_id = ?', run.id, run.batch_id, at, site);
    return { imported: rows.length, unresolved: rows.filter(row => row.source_entity_key_id == null).length,
      linked: rows.filter(row => row.wbs_id != null).length, unchanged: false, run_id: run.id };
  });
}
