import { createHash, randomUUID } from 'node:crypto';
import { appendAuditEvent } from './audit.mjs';
import { recordedPlacePath } from './places.mjs';
import { lockSite, scopedReference } from './place-asset-scope.mjs';
import { attachmentRecord, RepositoryError, requireRole, ROLES } from './repository.mjs';

const REF_KINDS = ['place', 'asset', 'document', 'evidence'];
const REVISION_STATUSES = ['draft', 'published', 'superseded'];
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const revisionColumns = `id, dossier_id, revision, supersedes_id, status, title, intended_use,
  excluded_place_ids, CAST(valid_until AS TEXT) AS valid_until,
  CAST(completion_due AS TEXT) AS completion_due, content_hash, published_by_id,
  CAST(published_at AS TEXT) AS published_at, created_by_id, created_at, updated_at`;

const fail = (status, message, code) => { throw new RepositoryError(status, message, code); };
const invalid = message => fail(400, message, 'VALIDATION_ERROR');

function object(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) invalid('Expected a JSON object.');
}

function validateInput(input, fields) {
  object(input);
  for (const key of Object.keys(input)) if (!fields.includes(key)) invalid(`Unsupported field: ${key}.`);
}

function validId(value, field) {
  if (typeof value !== 'string' || !uuidPattern.test(value)) invalid(`${field} must be a UUID.`);
  return value.toLowerCase();
}

function nonEmptyText(value, field, max = 200) {
  if (typeof value !== 'string' || !value.trim() || value.length > max || !value.isWellFormed() || value.includes('\0')) {
    invalid(`${field} must be a nonempty string of at most ${max} characters.`);
  }
  return value.trim();
}

function calendarDate(value, field) {
  if (value == null) return null;
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000')) {
    invalid(`${field} must be a valid YYYY-MM-DD date.`);
  }
  if (new Date(`${value}T00:00:00.000Z`).toISOString().slice(0, 10) !== value) {
    invalid(`${field} must be a valid YYYY-MM-DD date.`);
  }
  return value;
}

function dateText(value) {
  if (value == null) return null;
  return value instanceof Date ? value.toISOString().slice(0, 10) : String(value).slice(0, 10);
}

function excludedPlaceIds(value, required = false) {
  if (value == null && !required) return [];
  if (!Array.isArray(value) || value.length > 5000) invalid('excludedPlaceIds must be an array of place UUIDs.');
  return [...new Set(value.map((id, index) => validId(id, `excludedPlaceIds[${index}]`)))];
}

async function validateExcludedPlaces(db, value, siteId, user) {
  const ids = excludedPlaceIds(value, true);
  for (const id of ids) {
    const place = await db.get('SELECT id, site_id FROM places WHERE id = ?', id);
    await scopedReference(db, place, siteId, user, 'Place');
  }
  return ids;
}

function revisionContent(input, before = null) {
  const title = Object.hasOwn(input, 'title') || !before
    ? nonEmptyText(input.title, 'title', 200) : before.title;
  const intendedUse = Object.hasOwn(input, 'intendedUse') || !before
    ? nonEmptyText(input.intendedUse, 'intendedUse', 10000) : before.intended_use;
  const excluded = Object.hasOwn(input, 'excludedPlaceIds') || !before
    ? excludedPlaceIds(input.excludedPlaceIds ?? [], true)
    : JSON.parse(before.excluded_place_ids);
  const validUntil = Object.hasOwn(input, 'validUntil') || !before
    ? calendarDate(input.validUntil, 'validUntil') : dateText(before.valid_until);
  const completionDue = Object.hasOwn(input, 'completionDue') || !before
    ? calendarDate(input.completionDue, 'completionDue') : dateText(before.completion_due);
  return { title, intended_use: intendedUse, excluded_place_ids: excluded,
    valid_until: validUntil, completion_due: completionDue };
}

async function dossierRecord(db, id) {
  return await db.get('SELECT * FROM handover_dossiers WHERE id = ?', id);
}

function contextMatches(row, context = {}) {
  return (!context.siteId || String(row.site_id).toLowerCase() === String(context.siteId).toLowerCase())
    && (!context.dossierId || String(row.dossier_id).toLowerCase() === String(context.dossierId).toLowerCase());
}

const textCompare = (left, right) => left === right ? 0 : left < right ? -1 : 1;

async function revisionWithDossier(db, id) {
  return await db.get(`SELECT revision.id, revision.dossier_id, revision.revision, revision.supersedes_id,
      revision.status, revision.title, revision.intended_use, revision.excluded_place_ids,
      CAST(revision.valid_until AS TEXT) AS valid_until, CAST(revision.completion_due AS TEXT) AS completion_due,
      revision.content_hash, revision.published_by_id, CAST(revision.published_at AS TEXT) AS published_at,
      revision.created_by_id, revision.created_at, revision.updated_at, dossier.site_id
    FROM handover_dossier_revisions AS revision
    JOIN handover_dossiers AS dossier ON dossier.id = revision.dossier_id
    WHERE revision.id = ?`, id);
}

async function auditRevision(tx, { action, before, after, user, at, note }) {
  await appendAuditEvent(tx, {
    entityType: 'handover_revision', action,
    before: before ? { ...before, site_id: before.site_id } : undefined,
    after: { ...after, site_id: after.site_id },
    actor: user.id, at, note,
  });
}

async function readRefs(db, revisionId) {
  return await db.all(`SELECT id, revision_id, ref_kind, ref_id, label, ref_status, recorded_path, position, created_at
    FROM handover_revision_refs WHERE revision_id = ?
    ORDER BY ref_kind, position, id`, revisionId);
}

export function handoverContentHash(revision, refs) {
  const excluded = [...new Set(JSON.parse(revision.excluded_place_ids).map(id => String(id).toLowerCase()))].sort();
  const content = {
    dossier_id: revision.dossier_id,
    revision: Number(revision.revision),
    supersedes_id: revision.supersedes_id,
    title: revision.title,
    intended_use: revision.intended_use,
    excluded_place_ids: excluded,
    valid_until: dateText(revision.valid_until),
    completion_due: dateText(revision.completion_due),
    refs: [...refs].sort((left, right) => textCompare(left.ref_kind, right.ref_kind)
      || Number(left.position) - Number(right.position) || textCompare(left.ref_id, right.ref_id)).map(ref => ({
      ref_kind: ref.ref_kind,
      ref_id: ref.ref_id,
      label: ref.label,
      ref_status: ref.ref_status,
      recorded_path: ref.recorded_path,
      position: Number(ref.position),
    })),
  };
  return createHash('sha256').update(JSON.stringify(content)).digest('hex');
}

async function currentAttachmentPath(db, file) {
  const current = await db.get(`SELECT recorded_path FROM attachment_locations
    WHERE site_id = ? AND attachment_id = ? AND ended_at IS NULL`, file.site_id, file.id);
  return current?.recorded_path ?? null;
}

async function resolveReference(db, kind, id, siteId, user) {
  if (kind === 'place') {
    const place = await db.get('SELECT id, site_id, name, archived_at FROM places WHERE id = ?', id);
    const row = await scopedReference(db, place, siteId, user, 'Place');
    return { label: row.name, ref_status: row.archived_at ? 'archived' : 'active',
      recorded_path: await recordedPlacePath(db, id, siteId, user, { includeArchived: true }) };
  }
  if (kind === 'asset') {
    const asset = await db.get('SELECT id, site_id, tag, name, status FROM assets WHERE id = ?', id);
    const row = await scopedReference(db, asset, siteId, user, 'Asset');
    const position = await db.get(`SELECT recorded_path FROM asset_positions
      WHERE asset_id = ? AND site_id = ? AND valid_to IS NULL`, id, siteId);
    return { label: `${row.tag} · ${row.name}`, ref_status: row.status, recorded_path: position?.recorded_path ?? null };
  }
  const attachment = await db.get('SELECT id, site_id FROM attachments WHERE id = ?', id);
  await scopedReference(db, attachment, siteId, user, 'Attachment');
  const file = await attachmentRecord(db, id, user);
  return { label: file.filename, ref_status: 'available', recorded_path: await currentAttachmentPath(db, file) };
}

function publicRevision(row, refs) {
  let excluded;
  try { excluded = JSON.parse(row.excluded_place_ids); }
  catch { excluded = []; }
  return { ...row, revision: Number(row.revision), excluded_place_ids: excluded, refs };
}

export async function listDossiers(db, { siteId } = {}, user) {
  if (!user?.id) fail(401, 'Authentication required.', 'UNAUTHENTICATED');
  const site = validId(siteId, 'siteId');
  await requireRole(db, site, user, ROLES);
  const rows = await db.all(`SELECT dossier.id, dossier.site_id, dossier.title, dossier.current_revision_id,
      dossier.created_by_id, dossier.created_at, dossier.updated_at,
      (SELECT COUNT(*) FROM handover_dossier_revisions revision WHERE revision.dossier_id = dossier.id) AS revision_count,
      current.revision AS current_revision_number, current.status AS current_revision_status,
      current.title AS current_revision_title, current.content_hash AS current_revision_content_hash
    FROM handover_dossiers AS dossier
    LEFT JOIN handover_dossier_revisions AS current ON current.id = dossier.current_revision_id
    WHERE dossier.site_id = ? ORDER BY dossier.updated_at DESC, dossier.id`, site);
  return rows.map(row => ({
    ...row,
    revision_count: Number(row.revision_count),
    current_revision: row.current_revision_id ? {
      id: row.current_revision_id,
      revision: Number(row.current_revision_number),
      status: row.current_revision_status,
      title: row.current_revision_title,
      content_hash: row.current_revision_content_hash,
    } : null,
    current_revision_number: undefined,
    current_revision_status: undefined,
    current_revision_title: undefined,
    current_revision_content_hash: undefined,
  }));
}

export async function getDossier(db, id, user, context = {}) {
  if (!user?.id) fail(401, 'Authentication required.', 'UNAUTHENTICATED');
  const dossier = await dossierRecord(db, validId(id, 'id'));
  if (!dossier || !contextMatches(dossier, context)) fail(404, 'Handover dossier not found.', 'HANDOVER_DOSSIER_NOT_FOUND');
  await requireRole(db, dossier.site_id, user, ROLES);
  const revisions = (await db.all(`SELECT ${revisionColumns} FROM handover_dossier_revisions
    WHERE dossier_id = ? ORDER BY revision DESC`, dossier.id)).map(row => ({
    ...row, revision: Number(row.revision), excluded_place_ids: JSON.parse(row.excluded_place_ids),
  }));
  return { ...dossier, revisions,
    current_revision: revisions.find(row => row.id === dossier.current_revision_id) ?? null,
  };
}

export async function createDossier(db, input, user) {
  if (!user?.id) fail(401, 'Authentication required.', 'UNAUTHENTICATED');
  validateInput(input, ['siteId', 'title']);
  const siteId = validId(input.siteId, 'siteId');
  const title = nonEmptyText(input.title, 'title', 200);
  return await db.transaction(async tx => {
    await lockSite(tx, siteId, user);
    const id = randomUUID(), now = new Date().toISOString();
    const row = await tx.get(`INSERT INTO handover_dossiers
      (id, site_id, title, current_revision_id, created_by_id, created_at, updated_at)
      VALUES (?, ?, ?, NULL, ?, ?, ?) RETURNING *`, id, siteId, title, user.id, now, now);
    await appendAuditEvent(tx, { entityType: 'handover_dossier', action: 'create', after: row, actor: user.id, at: now });
    return await getDossier(tx, id, user, { siteId });
  });
}

export async function renameDossier(db, id, input, user, context = {}) {
  if (!user?.id) fail(401, 'Authentication required.', 'UNAUTHENTICATED');
  validateInput(input, ['title']);
  const title = nonEmptyText(input.title, 'title', 200);
  id = validId(id, 'id');
  const preview = await dossierRecord(db, id);
  if (!preview || !contextMatches(preview, context)) fail(404, 'Handover dossier not found.', 'HANDOVER_DOSSIER_NOT_FOUND');
  return await db.transaction(async tx => {
    await lockSite(tx, preview.site_id, user);
    const before = await dossierRecord(tx, id);
    if (!before) fail(404, 'Handover dossier not found.', 'HANDOVER_DOSSIER_NOT_FOUND');
    const now = new Date().toISOString();
    const after = await tx.get(`UPDATE handover_dossiers SET title = ?, updated_at = ?
      WHERE id = ? RETURNING *`, title, now, id);
    await appendAuditEvent(tx, { entityType: 'handover_dossier', action: 'update', before, after, actor: user.id, at: now });
    return await getDossier(tx, id, user, context);
  });
}

async function latestPublished(tx, dossierId) {
  return await tx.get(`SELECT ${revisionColumns} FROM handover_dossier_revisions
    WHERE dossier_id = ? AND status = 'published' ORDER BY revision DESC LIMIT 1`, dossierId);
}

export async function createRevision(db, input, user, context = {}) {
  if (!user?.id) fail(401, 'Authentication required.', 'UNAUTHENTICATED');
  validateInput(input, ['dossierId', 'supersedesId', 'title', 'intendedUse', 'excludedPlaceIds', 'validUntil', 'completionDue']);
  const dossierId = validId(input.dossierId, 'dossierId');
  const supersedesId = input.supersedesId == null ? null : validId(input.supersedesId, 'supersedesId');
  const content = revisionContent(input);
  const preview = await dossierRecord(db, dossierId);
  if (!preview || (context.siteId && String(preview.site_id).toLowerCase() !== String(context.siteId).toLowerCase())) {
    fail(404, 'Handover dossier not found.', 'HANDOVER_DOSSIER_NOT_FOUND');
  }
  return await db.transaction(async tx => {
    await lockSite(tx, preview.site_id, user);
    const dossier = await dossierRecord(tx, dossierId);
    if (!dossier) fail(404, 'Handover dossier not found.', 'HANDOVER_DOSSIER_NOT_FOUND');
    if (context.siteId && String(dossier.site_id).toLowerCase() !== String(context.siteId).toLowerCase()) {
      fail(404, 'Handover dossier not found.', 'HANDOVER_DOSSIER_NOT_FOUND');
    }
    content.excluded_place_ids = await validateExcludedPlaces(tx, content.excluded_place_ids, dossier.site_id, user);
    const now = new Date().toISOString();
    if (supersedesId) {
      const prior = await tx.get(`SELECT ${revisionColumns} FROM handover_dossier_revisions WHERE id = ?`, supersedesId);
      const published = await latestPublished(tx, dossierId);
      if (!prior || prior.dossier_id !== dossierId || prior.status !== 'published' || published?.id !== prior.id) {
        fail(409, 'The superseded revision must be the latest published revision of this dossier.', 'HANDOVER_SUPERSEDES_INVALID');
      }
      const superseded = await tx.get(`UPDATE handover_dossier_revisions
        SET status = 'superseded', updated_at = ? WHERE id = ? AND status = 'published' RETURNING ${revisionColumns}`,
      now, prior.id);
      if (!superseded) fail(409, 'The published revision changed. Read the dossier before retrying.', 'HANDOVER_SUPERSEDES_CONFLICT');
      const priorWithSite = { ...prior, site_id: dossier.site_id };
      await auditRevision(tx, { action: 'update', before: priorWithSite,
        after: { ...superseded, site_id: dossier.site_id }, user, at: now, note: 'Superseded by a new draft revision.' });
    } else if (await latestPublished(tx, dossierId)) {
      fail(409, 'A new revision after publication must name the published revision it supersedes.', 'HANDOVER_SUPERSEDES_REQUIRED');
    }
    const previous = await tx.get(`SELECT MAX(revision) AS revision FROM handover_dossier_revisions WHERE dossier_id = ?`, dossierId);
    const revision = Number(previous?.revision ?? 0) + 1;
    const row = await tx.get(`INSERT INTO handover_dossier_revisions
      (id, dossier_id, revision, supersedes_id, status, title, intended_use, excluded_place_ids,
       valid_until, completion_due, content_hash, created_by_id, created_at, updated_at)
      VALUES (?, ?, ?, ?, 'draft', ?, ?, ?, ?, ?, NULL, ?, ?, ?) RETURNING ${revisionColumns}`,
    randomUUID(), dossierId, revision, supersedesId, content.title, content.intended_use,
    JSON.stringify(content.excluded_place_ids), content.valid_until, content.completion_due, user.id, now, now);
    await tx.run('UPDATE handover_dossiers SET updated_at = ? WHERE id = ?', now, dossierId);
    await auditRevision(tx, { action: 'create', after: { ...row, site_id: dossier.site_id }, user, at: now });
    return await getRevision(tx, row.id, user, { siteId: dossier.site_id, dossierId });
  });
}

export async function updateDraftRevision(db, id, input, user, context = {}) {
  if (!user?.id) fail(401, 'Authentication required.', 'UNAUTHENTICATED');
  validateInput(input, ['title', 'intendedUse', 'excludedPlaceIds', 'validUntil', 'completionDue']);
  id = validId(id, 'id');
  const preview = await revisionWithDossier(db, id);
  if (!preview || !contextMatches(preview, context)) fail(404, 'Handover revision not found.', 'HANDOVER_REVISION_NOT_FOUND');
  if (preview.status !== 'draft') fail(409, 'Published and superseded revisions are immutable.', 'HANDOVER_REVISION_IMMUTABLE');
  return await db.transaction(async tx => {
    await lockSite(tx, preview.site_id, user);
    const before = await revisionWithDossier(tx, id);
    if (!before || !contextMatches(before, context)) fail(404, 'Handover revision not found.', 'HANDOVER_REVISION_NOT_FOUND');
    if (before.status !== 'draft') fail(409, 'Published and superseded revisions are immutable.', 'HANDOVER_REVISION_IMMUTABLE');
    const content = revisionContent(input, before);
    content.excluded_place_ids = await validateExcludedPlaces(tx, content.excluded_place_ids, before.site_id, user);
    const now = new Date().toISOString();
    const after = await tx.get(`UPDATE handover_dossier_revisions SET title = ?, intended_use = ?,
      excluded_place_ids = ?, valid_until = ?, completion_due = ?, updated_at = ?
      WHERE id = ? AND status = 'draft' RETURNING ${revisionColumns}`,
    content.title, content.intended_use, JSON.stringify(content.excluded_place_ids), content.valid_until,
    content.completion_due, now, id);
    if (!after) fail(409, 'Published and superseded revisions are immutable.', 'HANDOVER_REVISION_IMMUTABLE');
    await tx.run('UPDATE handover_dossiers SET updated_at = ? WHERE id = ?', now, before.dossier_id);
    await auditRevision(tx, { action: 'update', before, after: { ...after, site_id: before.site_id }, user, at: now });
    return await getRevision(tx, id, user, context);
  });
}

export async function addRevisionRef(db, revisionId, input, user, context = {}) {
  if (!user?.id) fail(401, 'Authentication required.', 'UNAUTHENTICATED');
  validateInput(input, ['refKind', 'refId', 'position']);
  if (!REF_KINDS.includes(input.refKind)) invalid('Invalid refKind.');
  const refKind = input.refKind;
  const refId = validId(input.refId, 'refId');
  if (input.position !== undefined && (!Number.isSafeInteger(input.position) || input.position < 0)) {
    invalid('position must be a non-negative integer.');
  }
  revisionId = validId(revisionId, 'revisionId');
  const preview = await revisionWithDossier(db, revisionId);
  if (!preview || !contextMatches(preview, context)) fail(404, 'Handover revision not found.', 'HANDOVER_REVISION_NOT_FOUND');
  if (preview.status !== 'draft') fail(409, 'Published and superseded revisions are immutable.', 'HANDOVER_REVISION_IMMUTABLE');
  return await db.transaction(async tx => {
    await lockSite(tx, preview.site_id, user);
    const revision = await revisionWithDossier(tx, revisionId);
    if (!revision || !contextMatches(revision, context)) fail(404, 'Handover revision not found.', 'HANDOVER_REVISION_NOT_FOUND');
    if (revision.status !== 'draft') fail(409, 'Published and superseded revisions are immutable.', 'HANDOVER_REVISION_IMMUTABLE');
    const resolved = await resolveReference(tx, refKind, refId, revision.site_id, user);
    const position = input.position ?? Number((await tx.get(`SELECT COALESCE(MAX(position), -1) + 1 AS position
      FROM handover_revision_refs WHERE revision_id = ?`, revisionId)).position);
    let row;
    try {
      row = await tx.get(`INSERT INTO handover_revision_refs
        (id, revision_id, ref_kind, ref_id, label, ref_status, recorded_path, position, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING *`, randomUUID(), revisionId, refKind, refId,
      resolved.label, resolved.ref_status, resolved.recorded_path, position, new Date().toISOString());
    } catch (error) {
      if (tx.isUniqueViolation(error)) fail(409, 'This reference is already in the revision.', 'HANDOVER_REF_DUPLICATE');
      throw error;
    }
    const now = new Date().toISOString();
    await tx.run('UPDATE handover_dossier_revisions SET updated_at = ? WHERE id = ?', now, revisionId);
    await tx.run('UPDATE handover_dossiers SET updated_at = ? WHERE id = ?', now, revision.dossier_id);
    await auditRevision(tx, { action: 'update', before: revision,
      after: { ...revision, updated_at: now, site_id: revision.site_id, reference: row }, user, at: now });
    return await getRevision(tx, revisionId, user, context);
  });
}

export async function removeRevisionRef(db, revisionId, refId, user, context = {}) {
  if (!user?.id) fail(401, 'Authentication required.', 'UNAUTHENTICATED');
  revisionId = validId(revisionId, 'revisionId');
  refId = validId(refId, 'refId');
  const preview = await revisionWithDossier(db, revisionId);
  if (!preview || !contextMatches(preview, context)) fail(404, 'Handover revision not found.', 'HANDOVER_REVISION_NOT_FOUND');
  if (preview.status !== 'draft') fail(409, 'Published and superseded revisions are immutable.', 'HANDOVER_REVISION_IMMUTABLE');
  return await db.transaction(async tx => {
    await lockSite(tx, preview.site_id, user);
    const revision = await revisionWithDossier(tx, revisionId);
    if (!revision || !contextMatches(revision, context)) fail(404, 'Handover revision not found.', 'HANDOVER_REVISION_NOT_FOUND');
    if (revision.status !== 'draft') fail(409, 'Published and superseded revisions are immutable.', 'HANDOVER_REVISION_IMMUTABLE');
    const removed = await tx.get('DELETE FROM handover_revision_refs WHERE id = ? AND revision_id = ? RETURNING *', refId, revisionId);
    if (!removed) fail(404, 'Handover reference not found.', 'HANDOVER_REF_NOT_FOUND');
    const now = new Date().toISOString();
    await tx.run('UPDATE handover_dossier_revisions SET updated_at = ? WHERE id = ?', now, revisionId);
    await tx.run('UPDATE handover_dossiers SET updated_at = ? WHERE id = ?', now, revision.dossier_id);
    await auditRevision(tx, { action: 'update', before: { ...revision, reference: removed },
      after: { ...revision, updated_at: now, site_id: revision.site_id, reference: null }, user, at: now });
    return await getRevision(tx, revisionId, user, context);
  });
}

export async function publishRevision(db, id, user, context = {}) {
  if (!user?.id) fail(401, 'Authentication required.', 'UNAUTHENTICATED');
  id = validId(id, 'id');
  const preview = await revisionWithDossier(db, id);
  if (!preview || !contextMatches(preview, context)) fail(404, 'Handover revision not found.', 'HANDOVER_REVISION_NOT_FOUND');
  if (preview.status !== 'draft') fail(409, 'Published and superseded revisions are immutable.', 'HANDOVER_REVISION_IMMUTABLE');
  return await db.transaction(async tx => {
    await lockSite(tx, preview.site_id, user);
    const revision = await revisionWithDossier(tx, id);
    if (!revision || !contextMatches(revision, context)) fail(404, 'Handover revision not found.', 'HANDOVER_REVISION_NOT_FOUND');
    if (revision.status !== 'draft') {
      fail(409, 'Another publication changed this revision. Read the dossier before retrying.', 'HANDOVER_REVISION_CONFLICT');
    }
    const published = await latestPublished(tx, revision.dossier_id);
    if (published && revision.supersedes_id !== published.id) {
      fail(409, 'a newer published revision exists; create a new draft that supersedes it',
        'HANDOVER_SUPERSEDES_REQUIRED');
    }
    const refs = await readRefs(tx, id);
    for (const ref of refs) {
      const resolved = await resolveReference(tx, ref.ref_kind, ref.ref_id, revision.site_id, user);
      await tx.run(`UPDATE handover_revision_refs SET label = ?, ref_status = ?, recorded_path = ? WHERE id = ?`,
        resolved.label, resolved.ref_status, resolved.recorded_path, ref.id);
      Object.assign(ref, resolved);
    }
    const hash = handoverContentHash(revision, refs), now = new Date().toISOString();
    const after = await tx.get(`UPDATE handover_dossier_revisions SET status = 'published', published_by_id = ?,
      published_at = ?, content_hash = ?, updated_at = ? WHERE id = ? AND status = 'draft'
      RETURNING ${revisionColumns}`, user.id, now, hash, now, id);
    if (!after) fail(409, 'Another publication changed this revision. Read the dossier before retrying.', 'HANDOVER_REVISION_CONFLICT');
    await tx.run('UPDATE handover_dossiers SET current_revision_id = ?, updated_at = ? WHERE id = ?',
      id, now, revision.dossier_id);
    await auditRevision(tx, { action: 'update', before: revision,
      after: { ...after, site_id: revision.site_id }, user, at: now, note: 'Revision published.' });
    return await getRevision(tx, id, user, context);
  });
}

export async function supersedeRevision(db, id, user, input = {}, context = {}) {
  if (!user?.id) fail(401, 'Authentication required.', 'UNAUTHENTICATED');
  validateInput(input, ['title', 'intendedUse', 'excludedPlaceIds', 'validUntil', 'completionDue']);
  id = validId(id, 'id');
  const preview = await revisionWithDossier(db, id);
  if (!preview || !contextMatches(preview, context)) fail(404, 'Handover revision not found.', 'HANDOVER_REVISION_NOT_FOUND');
  return await db.transaction(async tx => {
    await lockSite(tx, preview.site_id, user);
    const revision = await revisionWithDossier(tx, id);
    if (!revision || !contextMatches(revision, context)) fail(404, 'Handover revision not found.', 'HANDOVER_REVISION_NOT_FOUND');
    const dossier = await dossierRecord(tx, revision.dossier_id);
    if (revision.status !== 'published' || dossier?.current_revision_id !== id) {
      fail(409, 'Only the current published revision can be superseded.', 'HANDOVER_REVISION_NOT_CURRENT');
    }
    const content = revisionContent(input, revision);
    content.excluded_place_ids = await validateExcludedPlaces(tx, content.excluded_place_ids, revision.site_id, user);
    const now = new Date().toISOString();
    const superseded = await tx.get(`UPDATE handover_dossier_revisions SET status = 'superseded', updated_at = ?
      WHERE id = ? AND status = 'published' RETURNING ${revisionColumns}`, now, id);
    if (!superseded) fail(409, 'The current revision changed. Read the dossier before retrying.', 'HANDOVER_REVISION_NOT_CURRENT');
    const latest = await tx.get(`SELECT MAX(revision) AS revision FROM handover_dossier_revisions WHERE dossier_id = ?`, revision.dossier_id);
    const nextRevision = Number(latest.revision) + 1;
    const draft = await tx.get(`INSERT INTO handover_dossier_revisions
      (id, dossier_id, revision, supersedes_id, status, title, intended_use, excluded_place_ids,
       valid_until, completion_due, content_hash, created_by_id, created_at, updated_at)
      VALUES (?, ?, ?, ?, 'draft', ?, ?, ?, ?, ?, NULL, ?, ?, ?) RETURNING ${revisionColumns}`,
    randomUUID(), revision.dossier_id, nextRevision, id, content.title, content.intended_use,
    JSON.stringify(content.excluded_place_ids), content.valid_until, content.completion_due, user.id, now, now);
    await tx.run('UPDATE handover_dossiers SET updated_at = ? WHERE id = ?', now, revision.dossier_id);
    await auditRevision(tx, { action: 'update', before: revision,
      after: { ...superseded, site_id: revision.site_id }, user, at: now, note: 'Revision superseded by a new draft.' });
    await auditRevision(tx, { action: 'create', after: { ...draft, site_id: revision.site_id }, user, at: now });
    return await getRevision(tx, draft.id, user, { ...context, dossierId: revision.dossier_id });
  });
}

export async function getRevision(db, id, user, context = {}) {
  if (!user?.id) fail(401, 'Authentication required.', 'UNAUTHENTICATED');
  const revision = await revisionWithDossier(db, validId(id, 'id'));
  if (!revision || !contextMatches(revision, context)) fail(404, 'Handover revision not found.', 'HANDOVER_REVISION_NOT_FOUND');
  await requireRole(db, revision.site_id, user, ROLES);
  const refs = await readRefs(db, revision.id);
  const visibleRefs = [];
  for (const ref of refs) {
    if (ref.ref_kind === 'document' || ref.ref_kind === 'evidence') {
      try {
        await attachmentRecord(db, ref.ref_id, user);
      } catch (error) {
        if (error instanceof RepositoryError && [403, 404].includes(error.status)) continue;
        throw error;
      }
    }
    visibleRefs.push(ref);
  }
  const publicRow = publicRevision(revision, visibleRefs);
  publicRow.hash_valid = revision.status === 'draft' ? null
    : Boolean(revision.content_hash && revision.content_hash === handoverContentHash(revision, refs));
  return publicRow;
}

export { REVISION_STATUSES };
