import { createHash, randomUUID } from 'node:crypto';
import { moduleAllowed, requireModule } from './module-access.mjs';
import { memberProgressPerimeter, progressPerimeterClause } from './progress-perimeter.mjs';
import { REVIEW_ROLES, RepositoryError, requireRole } from './repository.mjs';

const entityTypes = ['hse_event', 'certification', 'tool', 'site', 'hse_asset', 'hse_inspection', 'hse_inspection_template', 'inspection_finding', 'purchase_order', 'purchase_order_item', 'package', 'package_item', 'shipment', 'shipment_receipt', 'deviation', 'task', 'place', 'asset', 'wbs_place_link', 'handover_dossier', 'handover_revision', 'handover_attestation', 'handover_release', 'handover_release_state', 'handover_execution_link', 'workforce_person_link', 'workforce_company_link', 'workforce_team_link', 'site_role_assignment', 'wbs', 'client_message', 'member_workforce_link', 'progress_declaration', 'document', 'document_revision', 'correspondence', 'correspondence_snapshot', 'correspondence_transmittal_item', 'quality_ncr', 'quality_ncr_response', 'quality_wir', 'itp_point', 'punch_item'];
const hseEntityTypes = ['hse_inspection_template', 'inspection_finding'];
const workforceEntityTypes = ['workforce_person_link', 'workforce_company_link', 'workforce_team_link'];
const workforceManagers = ['owner', 'editor'];
// The member-to-employee mapping names both a login and a workforce person, and
// only the owner declares it. Its events are withheld from every other role,
// in filtered and unfiltered listings alike.
const memberWorkforceEntityType = 'member_workforce_link';
// An execution link freezes the identifier, the label and the status of its
// target, and those are the data of the module that owns the target: the audit
// listing applies the same permission as the link listing itself. Keep the map
// aligned with TARGET_KIND_MODULES in handover-execution.mjs.
const executionTargetModules = { wbs: 'wbs', task: 'tasks', deviation: 'deviations' };
// A declaration names a percentage, its author and the item it is about. The
// listing applies the same progress module gate and the same derived perimeter
// as the declaration endpoints, so the audit trail is not a side door around
// them. The site-wide roles that declare everywhere see every declaration.
const declarationEntityType = 'progress_declaration';
// The register is gated by a strict module: its audit snapshots name titles and
// issuers, so the listing applies the same module gate as the register itself.
const documentEntityTypes = ['document', 'document_revision', 'correspondence', 'correspondence_snapshot', 'correspondence_transmittal_item'];
// The NCR register is a strict module too: its audit snapshots name the
// nonconformance and the response text, so the listing applies the same gate.
const qualityEntityTypes = ['quality_ncr', 'quality_ncr_response', 'quality_wir', 'itp_point', 'punch_item'];
// Literal, not the repository constant: repository imports this module for
// appendAuditEvent, so reading a repository binding here would be a TDZ cycle.
const declarationSiteRoles = new Set(['owner', 'editor', 'site_manager', 'demo_user']);
const actions = ['create', 'update', 'delete', 'move', 'archive', 'revoke'];
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const seededTemplateId = /^tpl_[a-z][a-z0-9_]{1,63}_v1$/;
const metadata = new Set(['id', 'site_id', 'created_at', 'updated_at', 'deleted_at']);
// F-24: future hse_event audit rows prove the event without replicating its
// narrative/personal snapshot fields; the domain row keeps them unchanged.
const hseEventMinimizedFields = new Set(['persons_involved', 'notes', 'measures', 'location']);
const invalid = message => { throw new RepositoryError(400, message, 'AUDIT_INVALID'); };

function validId(value, field) {
  if (typeof value !== 'string' || !uuid.test(value)) invalid(`${field} must be a UUID.`);
  return value.toLowerCase();
}

// PostgreSQL audit identifiers are UUIDs. Seeded template IDs are readable text.
function templateAuditId(id) {
  const hash = createHash('sha256').update(`siteassistant:hse_inspection_template:${id}`).digest('hex');
  return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-8${hash.slice(13, 16)}-a${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
}

// Internal append primitive: callers supply the same transaction as the domain write.
// Snapshots contain persisted columns only, never joined personnel or derived status.
// A table keyed by more than one column has no single row id; such a caller names
// the entity id explicitly instead of borrowing an unrelated column.
export async function appendAuditEvent(tx, { entityType, action, before, after, actor, at = new Date().toISOString(), note, entityId: explicitEntityId }) {
  if (!entityTypes.includes(entityType) || !actions.includes(action)) invalid('Invalid audit event.');
  const snapshot = row => JSON.parse(JSON.stringify({ ...row, deleted_at: row.deleted_at ?? null }));
  const row = snapshot(action === 'delete' ? before : after);
  let changes;
  if (['update', 'move', 'archive', 'revoke'].includes(action)) {
    const previous = snapshot(before);
    changes = Object.fromEntries(Object.entries(row)
      .filter(([key, value]) => !metadata.has(key) && value !== previous[key])
      .map(([key, value]) => [key, { from: previous[key], to: value }]));
  } else {
    changes = action === 'create'
      ? Object.fromEntries(Object.entries(row).filter(([, value]) => value !== null))
      : row;
  }
  if (entityType === 'hse_event') for (const field of hseEventMinimizedFields) delete changes[field];
  if (note != null) changes.note = note;
  const seededTemplate = entityType === 'hse_inspection_template' && seededTemplateId.test(row.id);
  if (seededTemplate) changes.template_id = row.id;
  const entityId = explicitEntityId ?? (seededTemplate ? templateAuditId(row.id) : row.id);
  await tx.run(`INSERT INTO audit_events (id, site_id, entity_type, entity_id, action, at, actor, changes)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`, randomUUID(), entityType === 'site' ? row.id : row.site_id, entityType, entityId, action,
  at, actor, JSON.stringify(changes));
}

// Reads describe only the object accessed; no entity or personnel snapshot is needed.
export async function appendAttachmentRead(db, attachment, user) {
  await db.run(`INSERT INTO audit_events (id, site_id, entity_type, entity_id, action, at, actor, changes)
    VALUES (?, ?, ?, ?, 'read', ?, ?, ?)`, randomUUID(), attachment.site_id, attachment.entity_type,
  attachment.entity_id, new Date().toISOString(), user.id,
  JSON.stringify({ attachment: { id: attachment.id, filename: attachment.filename } }));
}

// A dossier export is a read of the whole dossier. The event is written before
// the streaming response starts and repeats the root digest and the counts the
// client receives, so a failed audit write stops the export before any bytes.
export async function appendHandoverExport(db, {
  siteId, dossierId, revisionId, revisionNumber, revisionContentHash, manifestSha256,
  lang, includedFiles, missingAttachments, restrictedRefsExcluded, formatVersion,
  exportId, at = new Date().toISOString(),
}, user) {
  if (!user?.id) throw new RepositoryError(401, 'Authentication required.', 'UNAUTHENTICATED');
  const changes = {
    revision_id: revisionId,
    revision_number: revisionNumber,
    revision_content_hash: revisionContentHash,
    manifest_sha256: manifestSha256,
    lang,
    included_files: includedFiles,
    missing_attachments: missingAttachments,
    restricted_refs_excluded: restrictedRefsExcluded,
    format_version: formatVersion,
    export_id: exportId,
  };
  await db.run(`INSERT INTO audit_events (id, site_id, entity_type, entity_id, action, at, actor, changes)
    VALUES (?, ?, 'handover_dossier', ?, 'read', ?, ?, ?)`,
  randomUUID(), siteId, dossierId, at, user.id, JSON.stringify(changes));
}

// H3-6d: legacy structured medical certifications are preserved, together
// with their audit rows, but neither the rows nor their snapshots are exposed
// by any audit read. The entity row check is portable SQL and keeps the event
// hidden even when its diff does not mention the category (a notes edit, for
// example); the JSON fallback covers orphan snapshots whose entity row is gone.
async function hiddenMedicalCertificationAuditEventIds(db, siteId) {
  const rows = await db.all(`SELECT id, changes FROM audit_events
    WHERE site_id = ? AND entity_type = 'certification' AND changes LIKE ?`, siteId, '%medical%');
  const ids = [];
  for (const row of rows) {
    let changes;
    try { changes = JSON.parse(row.changes); } catch { continue; }
    const category = changes?.category;
    if (category === 'medical'
      || (category && typeof category === 'object'
        && (category.from === 'medical' || category.to === 'medical'))) ids.push(row.id);
  }
  return ids;
}

// The target kinds whose module the reader is denied. Their snapshots stay in
// the audit log and stay readable by whoever keeps the permission; they are
// withheld only from the reader who cannot read the module the target belongs to.
async function deniedExecutionTargets(db, siteId, user) {
  const denied = [];
  for (const [kind, module] of Object.entries(executionTargetModules)) {
    if (!await moduleAllowed(db, siteId, user, module)) denied.push(kind);
  }
  return denied;
}

async function filters(db, { siteId, entityType, entityId }, user) {
  if (!user?.id) throw new RepositoryError(401, 'Authentication required.', 'UNAUTHENTICATED');
  const site = validId(siteId, 'site_id');
  const role = await requireRole(db, site, user, REVIEW_ROLES);
  const clauses = ['site_id = ?'], values = [site];
  if (entityType != null && entityType !== '') {
    if (!entityTypes.includes(entityType)) invalid('Invalid entity_type.');
    if (entityType === 'wbs_place_link' || entityType === 'wbs') await requireModule(db, site, user, 'wbs');
    if (hseEntityTypes.includes(entityType)) await requireModule(db, site, user, 'hse');
    if (workforceEntityTypes.includes(entityType)) {
      await requireRole(db, site, user, workforceManagers);
      await requireModule(db, site, user, 'workforce_names');
      await requireModule(db, site, user, 'registry');
    }
    if (entityType === memberWorkforceEntityType) await requireRole(db, site, user, ['owner']);
    if (entityType === declarationEntityType) {
      await requireModule(db, site, user, 'progress');
      if (!declarationSiteRoles.has(role)) {
        const perimeter = await memberProgressPerimeter(db, site, user.id);
        const fragment = progressPerimeterClause(perimeter.teamId);
        clauses.push(`EXISTS (SELECT 1 FROM progress_declarations d JOIN site_progress_items s
          ON s.id = d.site_progress_item_id WHERE d.id = audit_events.entity_id AND ${fragment.sql})`);
        values.push(...fragment.values);
      }
    }
    if (documentEntityTypes.includes(entityType)) await requireModule(db, site, user, 'documents');
    if (qualityEntityTypes.includes(entityType)) await requireModule(db, site, user, 'quality');
    clauses.push('entity_type = ?'); values.push(entityType);
  } else {
    if (!await moduleAllowed(db, site, user, 'wbs')) clauses.push("entity_type NOT IN ('wbs_place_link', 'wbs')");
    if (!await moduleAllowed(db, site, user, 'hse')) {
      clauses.push('entity_type NOT IN (?, ?)'); values.push(...hseEntityTypes);
    }
    if (role !== 'owner') {
      clauses.push('entity_type <> ?'); values.push(memberWorkforceEntityType);
    }
    if (!workforceManagers.includes(role) ||
        !await moduleAllowed(db, site, user, 'workforce_names') ||
        !await moduleAllowed(db, site, user, 'registry')) {
      clauses.push(`entity_type NOT IN (${workforceEntityTypes.map(() => '?').join(', ')})`);
      values.push(...workforceEntityTypes);
    }
    if (!await moduleAllowed(db, site, user, 'progress')) {
      clauses.push('entity_type <> ?'); values.push(declarationEntityType);
    } else if (!declarationSiteRoles.has(role)) {
      const perimeter = await memberProgressPerimeter(db, site, user.id);
      const fragment = progressPerimeterClause(perimeter.teamId);
      clauses.push(`(entity_type <> ? OR EXISTS (SELECT 1 FROM progress_declarations d
        JOIN site_progress_items s ON s.id = d.site_progress_item_id
        WHERE d.id = audit_events.entity_id AND ${fragment.sql}))`);
      values.push(declarationEntityType, ...fragment.values);
    }
    if (!await moduleAllowed(db, site, user, 'documents')) {
      clauses.push(`entity_type NOT IN (${documentEntityTypes.map(() => '?').join(', ')})`);
      values.push(...documentEntityTypes);
    }
    if (!await moduleAllowed(db, site, user, 'quality')) {
      clauses.push(`entity_type NOT IN (${qualityEntityTypes.map(() => '?').join(', ')})`);
      values.push(...qualityEntityTypes);
    }
  }
  if (entityType == null || entityType === '' || entityType === 'handover_execution_link') {
    const denied = await deniedExecutionTargets(db, site, user);
    if (denied.length) {
      clauses.push(`(entity_type <> 'handover_execution_link' OR NOT EXISTS (
        SELECT 1 FROM handover_execution_links link WHERE link.id = entity_id
        AND link.target_kind IN (${denied.map(() => '?').join(', ')})))`);
      values.push(...denied);
    }
  }
  if (entityId != null && entityId !== '') {
    clauses.push('entity_id = ?');
    values.push(entityType === 'hse_inspection_template' && seededTemplateId.test(entityId)
      ? templateAuditId(entityId) : validId(entityId, 'entity_id'));
  }
  // Legacy medical certification events stay stored but are withheld from every
  // filtered and unfiltered read and count, including the UI panels.
  clauses.push(`NOT (audit_events.entity_type = 'certification' AND EXISTS (
    SELECT 1 FROM employee_certifications cert
    WHERE cert.id = audit_events.entity_id AND cert.category = 'medical'))`);
  const hiddenMedicalEvents = await hiddenMedicalCertificationAuditEventIds(db, site);
  if (hiddenMedicalEvents.length) {
    clauses.push(`audit_events.id NOT IN (${hiddenMedicalEvents.map(() => '?').join(', ')})`);
    values.push(...hiddenMedicalEvents);
  }
  return { where: clauses.join(' AND '), values };
}

export async function listAuditEvents(db, input = {}, user) {
  const { where, values } = await filters(db, input, user);
  // Qualify only bare column names: a name already reached through an alias or
  // a table (s.site_id, audit_events.entity_id) must stay as written, or a
  // nested subquery would be rewritten into invalid SQL.
  const qualifiedWhere = where.replace(/(?<![\w.])(site_id|entity_type|entity_id)\b/g, 'audit_events.$1');
  return await db.all(`SELECT audit_events.*, users.name AS actor_name FROM audit_events
    LEFT JOIN users ON audit_events.actor = users.id
    WHERE ${qualifiedWhere} ORDER BY audit_events.at DESC, audit_events.id DESC LIMIT ? OFFSET ?`,
    ...values, input.limit ?? 50, input.offset ?? 0);
}

export async function countAuditEvents(db, input = {}, user) {
  const { where, values } = await filters(db, input, user);
  return Number((await db.get(`SELECT COUNT(*) AS total FROM audit_events WHERE ${where}`, ...values)).total);
}
