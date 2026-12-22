import { createHash, randomUUID } from 'node:crypto';
import { crc32 as zlibCrc32 } from 'node:zlib';
import { appendHandoverExport } from './audit.mjs';
import { attestationHash, DEFAULT_REQUIRED_SIGNATORIES } from './handover-attestations.mjs';
import { handoverContentHash } from './handover-dossiers.mjs';
import { publicReleaseDecision, publicReleaseStateEvent } from './handover-releases.mjs';
import { buildTextPdf } from './pdf-minimal.mjs';
import { requireUser, uuid } from './place-asset-scope.mjs';
import { attachmentRecord, RepositoryError, requireRole, ROLES } from './repository.mjs';
import { ObjectStorageError, S3Storage } from './s3.mjs';
import { zipComment, zipStoreChunks } from './zip-store.mjs';

export const FORMAT = 'siteassistant-handover-dossier-export';
export const FORMAT_VERSION = 1;
export const ZIP_PROFILE = 'store-no-zip64';
export const PDF_TEXT_ENCODING = 'WinAnsi';
export const MAX_EXPORT_ATTACHMENT_BYTES = 256 * 1024 * 1024;
export const MAX_EXPORT_ATTACHMENTS = 200;
export const MAX_EXPORT_REFS = 5000;
export const EXPORT_LIMITS = Object.freeze({
  max_attachment_bytes: MAX_EXPORT_ATTACHMENT_BYTES,
  max_attachments: MAX_EXPORT_ATTACHMENTS,
  max_refs: MAX_EXPORT_REFS,
});
export const EXPORT_DECLARATIONS = Object.freeze([
  'This package is an export of a handover dossier revision and is not a digital signature or a qualified electronic signature.',
  'Restricted references are excluded and counted only in restricted_refs_excluded; excluded references expose no identifiers.',
  'Digests and sizes of attachments are recomputed at export; a digest mismatch is declared and does not block the export.',
  'generated_at, export_id and the effective release state computed at export time are outside manifest.json and are recorded in the ZIP comment, HTTP headers and audit trail.',
  'PDF summary text uses WinAnsi encoding; characters outside WinAnsi are replaced with ?. The full UTF-8 text is preserved in dossier.json.',
  'Release decisions and state events are recorded facts; no effective release state is computed in this package.',
  'Attestations are application-level attestations verified with attestationHash; they are not digital signatures.',
]);

const LANGS = ['it', 'en'];
const reject = (status, code, message) => { throw new RepositoryError(status, message, code); };
const invalid = message => reject(400, 'VALIDATION_ERROR', message);
const textCompare = (left, right) => left === right ? 0 : left < right ? -1 : 1;
const sha256Hex = value => createHash('sha256').update(value).digest('hex');

const canonical = value => {
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).filter(key => value[key] !== undefined).sort()
      .map(key => [key, canonical(value[key])]));
  }
  return value;
};

export function canonicalJsonBytes(value) {
  return Buffer.from(JSON.stringify(canonical(value), null, 2) + '\n', 'utf8');
}

function tooLarge(resource, limit) {
  const error = new RepositoryError(413, `Export exceeds the ${resource} limit of ${limit}.`, 'HANDOVER_EXPORT_TOO_LARGE');
  error.limit = limit;
  error.resource = resource;
  throw error;
}

function storageUnavailable(cause) {
  const error = new RepositoryError(503, 'Attachment storage is unavailable.', 'STORAGE_UNAVAILABLE');
  if (cause) error.cause = cause;
  return error;
}

function isMissingStorageObject(error) {
  return error instanceof ObjectStorageError
    && (error.code === 'STORAGE_NOT_FOUND' || error.status === 404);
}

const PDF_TEXT = {
  it: {
    title: 'Dossier probatorio di handover - esportazione verificabile',
    site: 'Sito',
    dossier: 'Dossier',
    dossierTitle: 'Titolo del dossier',
    revision: 'Revisione',
    revisionId: 'ID revisione',
    revisionStatus: 'Stato revisione',
    supersedes: 'Sostituisce',
    language: 'Lingua',
    contentHash: 'Hash del contenuto della revisione',
    hashValidity: 'Verifica hash revisione',
    hashStatus: 'Stato hash',
    hashValues: { verified: 'verificato', invalid: 'non valido', not_verifiable_in_selection: 'non verificabile nella selezione' },
    files: 'File inclusi',
    fileLineLabel: 'file',
    integrityLabel: 'integrità',
    unavailable: 'Allegati mancanti',
    noUnavailable: 'Nessun allegato mancante.',
    unavailableLineLabel: 'mancante',
    restricted: 'Riferimenti ristretti esclusi',
    attestations: 'Attestazioni',
    attestationSummary: 'Firmatari richiesti: %s; attestazioni registrate: %s; completo: %s',
    attestationLine: 'Posizione %s - persona %s (%s) - azienda %s - autorità %s - delegazione %s - attestato il %s - hash %s - hash valido %s',
    attestationText: 'Testo: %s',
    noAttestation: 'Nessuna attestazione registrata (non attestato).',
    releaseDecisions: 'Decisioni di rilascio registrate',
    noReleaseDecisions: 'Nessuna decisione di rilascio registrata.',
    releaseLine: 'decisione %s - esito %s - revisione %s (%s) - decisa il %s - condizioni %s - misure %s - perimetro %s - destinatari %s - validità %s - azioni residue %s',
    releaseEvents: 'Eventi di stato registrati',
    noReleaseEvents: 'Nessun evento di stato registrato.',
    eventLine: 'evento %s - decisione %s - tipo %s - creato il %s - sospeso fino al %s - motivo %s',
    effectiveStateNote: 'Lo stato effettivo di rilascio alla generazione non è incluso nel manifest o nel dossier.json: il destinatario lo ricalcola dalle decisioni e dagli eventi registrati.',
    limits: 'Limiti dichiarati',
    limitLine: 'byte massimi allegati %s; allegati massimi %s; riferimenti massimi %s; profilo ZIP %s; codifica testo PDF %s',
    declarations: 'Dichiarazioni',
    declaration1: 'Questo pacchetto è un\'esportazione di una revisione del dossier di handover e non è una firma digitale né una firma elettronica qualificata.',
    declaration2: 'I riferimenti ristretti sono esclusi e conteggiati solo in restricted_refs_excluded; i riferimenti esclusi non espongono identificativi.',
    declaration3: 'I digest e le dimensioni degli allegati sono ricalcolati all\'esportazione; un digest non corrispondente viene dichiarato e non blocca l\'esportazione.',
    declaration4: 'generated_at, export_id e lo stato effettivo di rilascio calcolato all\'esportazione sono fuori da manifest.json e sono registrati nel commento ZIP, negli header HTTP e nell\'audit.',
    declaration5: 'Il testo del PDF di sintesi usa la codifica WinAnsi; i caratteri fuori da WinAnsi sono sostituiti con ?. Il testo UTF-8 completo resta in dossier.json.',
    declaration6: 'Le decisioni di rilascio e gli eventi di stato sono fatti registrati; nessuno stato effettivo di rilascio è calcolato in questo pacchetto.',
    declaration7: 'Le attestazioni sono attestazioni applicative verificate con attestationHash; non sono firme digitali.',
    verification: 'Istruzioni di verifica',
    verification1: 'Ricalcolare lo sha256 di ogni file e confrontarlo con manifest.json e con i valori indicati in questo PDF.',
    verification2: 'Confrontare lo sha256 di manifest.json con l\'header X-Export-SHA256 e con l\'audit.',
    verification3: 'Verificare ogni attestation_hash con la regola attestationHash e ogni revision_content_hash con la regola handoverContentHash.',
    verification4: 'Verificare le entry ZIP store-only, il CRC32 e l\'assenza di ZIP64; il commento ZIP contiene export_id e generated_at.',
    note: 'Questa esportazione non è una firma digitale o legale. Le attestazioni applicative non sostituiscono una firma qualificata.',
  },
  en: {
    title: 'Handover evidence dossier - verifiable export',
    site: 'Site',
    dossier: 'Dossier',
    dossierTitle: 'Dossier title',
    revision: 'Revision',
    revisionId: 'Revision ID',
    revisionStatus: 'Revision status',
    supersedes: 'Supersedes',
    language: 'Language',
    contentHash: 'Revision content hash',
    hashValidity: 'Revision hash verification',
    hashStatus: 'Hash status',
    hashValues: { verified: 'verified', invalid: 'invalid', not_verifiable_in_selection: 'not verifiable in selection' },
    files: 'Included files',
    fileLineLabel: 'file',
    integrityLabel: 'integrity',
    unavailable: 'Unavailable attachments',
    noUnavailable: 'No missing attachment.',
    unavailableLineLabel: 'missing',
    restricted: 'Restricted references excluded',
    attestations: 'Attestations',
    attestationSummary: 'Required signatories: %s; recorded attestations: %s; complete: %s',
    attestationLine: 'Position %s - person %s (%s) - company %s - authority %s - delegation %s - attested at %s - hash %s - hash valid %s',
    attestationText: 'Text: %s',
    noAttestation: 'No attestation recorded (not attested).',
    releaseDecisions: 'Recorded release decisions',
    noReleaseDecisions: 'No release decision recorded.',
    releaseLine: 'decision %s - outcome %s - revision %s (%s) - decided at %s - conditions %s - measures %s - perimeter %s - users %s - validity %s - residual actions %s',
    releaseEvents: 'Recorded state events',
    noReleaseEvents: 'No state event recorded.',
    eventLine: 'event %s - decision %s - kind %s - created at %s - suspended until %s - reason %s',
    effectiveStateNote: 'The effective release state at generation is not included in the manifest or dossier.json: the recipient recomputes it from the recorded decisions and events.',
    limits: 'Declared limits',
    limitLine: 'max attachment bytes %s; max attachments %s; max refs %s; ZIP profile %s; PDF text encoding %s',
    declarations: 'Declarations',
    declaration1: 'This package is an export of a handover dossier revision and is not a digital signature or a qualified electronic signature.',
    declaration2: 'Restricted references are excluded and counted only in restricted_refs_excluded; excluded references expose no identifiers.',
    declaration3: 'Digests and sizes of attachments are recomputed at export; a digest mismatch is declared and does not block the export.',
    declaration4: 'generated_at, export_id and the effective release state computed at export time are outside manifest.json and are recorded in the ZIP comment, HTTP headers and audit trail.',
    declaration5: 'PDF summary text uses WinAnsi encoding; characters outside WinAnsi are replaced with ?. The full UTF-8 text is preserved in dossier.json.',
    declaration6: 'Release decisions and state events are recorded facts; no effective release state is computed in this package.',
    declaration7: 'Attestations are application-level attestations verified with attestationHash; they are not digital signatures.',
    verification: 'Verification instructions',
    verification1: 'Recompute sha256 of every file and compare it with manifest.json and with the values shown in this PDF.',
    verification2: 'Compare sha256 of manifest.json with the X-Export-SHA256 header and with the audit trail.',
    verification3: 'Verify every attestation_hash with the attestationHash rule and every revision_content_hash with the handoverContentHash rule.',
    verification4: 'Verify store-only ZIP entries, CRC32 and the absence of ZIP64; the ZIP comment contains export_id and generated_at.',
    note: 'This export is not a digital or legal signature. Application attestations do not replace a qualified signature.',
  },
};

function formatLine(template, ...values) {
  let index = 0;
  return template.replace(/%s/g, () => String(values[index++] ?? ''));
}

export function buildExportManifest({
  siteId, dossierId, dossierTitle, revisionId, revisionNumber, revisionStatus, supersedesId,
  revisionContentHash, hashValid, hashStatus, files, unavailable, restrictedRefsExcluded,
  attestation, releaseDecisions, releaseStateEvents,
}) {
  return {
    format: FORMAT,
    format_version: FORMAT_VERSION,
    zip_profile: ZIP_PROFILE,
    text_encoding: PDF_TEXT_ENCODING,
    site_id: siteId,
    dossier_id: dossierId,
    dossier_title: dossierTitle,
    revision_id: revisionId,
    revision_number: Number(revisionNumber),
    revision_status: revisionStatus,
    supersedes_id: supersedesId ?? null,
    revision_content_hash: revisionContentHash,
    hash_valid: hashValid,
    hash_status: hashStatus,
    files,
    unavailable,
    restricted_refs_excluded: restrictedRefsExcluded,
    attestation,
    release_decisions: releaseDecisions,
    release_state_events: releaseStateEvents,
    limits: { ...EXPORT_LIMITS },
    declarations: [...EXPORT_DECLARATIONS],
  };
}

function loadRevision(db, dossierId, siteId, revisionId) {
  return db.get(`SELECT revision.id, revision.dossier_id, revision.revision, revision.supersedes_id,
      revision.status, revision.title, revision.intended_use, revision.excluded_place_ids,
      CAST(revision.valid_until AS TEXT) AS valid_until, CAST(revision.completion_due AS TEXT) AS completion_due,
      revision.content_hash, revision.published_by_id, CAST(revision.published_at AS TEXT) AS published_at,
      revision.created_by_id, revision.created_at, revision.updated_at, dossier.site_id AS site_id
    FROM handover_dossier_revisions AS revision
    JOIN handover_dossiers AS dossier ON dossier.id = revision.dossier_id
    WHERE revision.id = ? AND revision.dossier_id = ? AND dossier.site_id = ?`, revisionId, dossierId, siteId);
}

function attachmentFilename(value) {
  const filename = String(value ?? '');
  if (!filename || filename === '.' || filename === '..' || /[\\/\u0000-\u001f\u007f]/.test(filename)) {
    reject(500, 'HANDOVER_EXPORT_INVALID_ATTACHMENT', 'Attachment filename cannot be placed in the export.');
  }
  return filename;
}

async function measureAttachment(storage, locator, remainingBytes) {
  let stream;
  try {
    stream = await storage.get(locator);
  } catch (error) {
    if (isMissingStorageObject(error)) return { missing: true };
    throw storageUnavailable(error);
  }
  if (!stream || typeof stream[Symbol.asyncIterator] !== 'function') {
    if (stream && typeof stream.destroy === 'function') stream.destroy();
    throw storageUnavailable();
  }
  const hash = createHash('sha256');
  let size = 0;
  let crc = 0;
  try {
    for await (const raw of stream) {
      const chunk = Buffer.isBuffer(raw) ? raw : Buffer.from(raw);
      if (!chunk.length) continue;
      size += chunk.length;
      if (size > remainingBytes) tooLarge('attachment_bytes', MAX_EXPORT_ATTACHMENT_BYTES);
      hash.update(chunk);
      crc = zlibCrc32(chunk, crc) >>> 0;
    }
  } catch (error) {
    if (error instanceof RepositoryError) throw error;
    throw storageUnavailable(error);
  } finally {
    if (stream && typeof stream.destroy === 'function') stream.destroy();
  }
  return { missing: false, size, sha256: hash.digest('hex'), crc32: crc };
}

async function* verifiedAttachmentChunks(stream, expected) {
  const hash = createHash('sha256');
  let size = 0;
  try {
    for await (const raw of stream) {
      const chunk = Buffer.isBuffer(raw) ? raw : Buffer.from(raw);
      if (!chunk.length) continue;
      hash.update(chunk);
      size += chunk.length;
      yield chunk;
    }
  } finally {
    if (stream && typeof stream.destroy === 'function') stream.destroy();
  }
  const actual = hash.digest('hex');
  if (size !== expected.size || actual !== expected.sha256) {
    const error = new Error('Attachment bytes changed between export passes.');
    error.code = 'HANDOVER_EXPORT_SECOND_PASS_MISMATCH';
    throw error;
  }
}

function buildSummaryPdf({
  lang, siteRow, dossier, revision, revisionNumber, hashValid, hashStatus,
  files, unavailable, restrictedRefsExcluded, attestationSummary, attestations,
  releaseDecisions, releaseStateEvents,
}) {
  const t = PDF_TEXT[lang];
  const blocks = [];
  const add = (text, style = 'body') => blocks.push({ text: String(text ?? ''), style });
  add(t.title, 'title');
  add(`${t.site}: ${siteRow.code} - ${siteRow.name} (${siteRow.id})`);
  add(`${t.dossier}: ${dossier.id}`);
  add(`${t.dossierTitle}: ${dossier.title}`);
  add(`${t.revision}: ${revisionNumber}`);
  add(`${t.revisionId}: ${revision.id}`);
  add(`${t.revisionStatus}: ${revision.status}`);
  add(`${t.supersedes}: ${revision.supersedes_id ?? 'null'}`);
  add(`${t.language}: ${lang}`);
  add(`${t.contentHash}: ${revision.content_hash ?? 'null'}`);
  add(`${t.hashValidity}: ${hashValid === null ? 'null' : String(hashValid)}`);
  add(`${t.hashStatus}: ${hashStatus} (${t.hashValues[hashStatus] ?? hashStatus})`);

  add(t.files, 'heading');
  for (const file of files) {
    add(file.path, 'mono');
    add(`kind=${file.kind} sha256=${file.sha256} size=${file.size} ${t.integrityLabel}=${file.integrity}`, 'mono');
  }

  add(t.unavailable, 'heading');
  if (!unavailable.length) add(t.noUnavailable);
  for (const item of unavailable) {
    add(`${item.attachment_id} | ${item.filename}`, 'mono');
    add(`availability=${item.availability} reason=${item.reason}`, 'mono');
    add(`recorded_sha256=${item.recorded_content_sha256}`, 'mono');
    add(`recorded_size=${item.recorded_size}`, 'mono');
  }
  add(`${t.restricted}: ${restrictedRefsExcluded}`);

  add(t.attestations, 'heading');
  add(formatLine(t.attestationSummary, attestationSummary.required_signatories,
    attestationSummary.attested_count, attestationSummary.complete));
  if (!attestations.length) add(t.noAttestation);
  for (const attestation of attestations) {
    const evidence = attestation.evidence ?? {};
    const person = evidence.person ?? {};
    const company = person.company ?? evidence.company ?? null;
    const authority = evidence.authority ?? {};
    add(formatLine(t.attestationLine, attestation.position, person.label ?? attestation.person_id,
      attestation.person_id, company?.label ?? 'null', authority.role ?? 'null',
      attestation.delegation_id ?? 'null', attestation.attested_at,
      attestation.attestation_hash, attestation.hash_valid));
    add(formatLine(t.attestationText, attestation.text));
  }

  add(t.releaseDecisions, 'heading');
  if (!releaseDecisions.length) add(t.noReleaseDecisions);
  for (const decision of releaseDecisions) {
    add(formatLine(t.releaseLine, decision.id, decision.outcome, decision.revision_number,
      decision.revision_id, decision.decided_at, JSON.stringify(decision.conditions),
      JSON.stringify(decision.measures), JSON.stringify(decision.scope), JSON.stringify(decision.users),
      JSON.stringify(decision.validity), JSON.stringify(decision.residual_actions)));
  }
  add(t.releaseEvents, 'heading');
  if (!releaseStateEvents.length) add(t.noReleaseEvents);
  for (const event of releaseStateEvents) {
    add(formatLine(t.eventLine, event.id, event.decision_id, event.kind, event.created_at,
      event.suspended_until ?? 'null', event.reason));
  }
  add(t.effectiveStateNote);

  add(t.limits, 'heading');
  add(formatLine(t.limitLine, MAX_EXPORT_ATTACHMENT_BYTES, MAX_EXPORT_ATTACHMENTS, MAX_EXPORT_REFS,
    ZIP_PROFILE, PDF_TEXT_ENCODING));

  add(t.declarations, 'heading');
  for (const key of ['declaration1', 'declaration2', 'declaration3', 'declaration4', 'declaration5', 'declaration6', 'declaration7']) {
    add(t[key]);
  }

  add(t.verification, 'heading');
  for (const key of ['verification1', 'verification2', 'verification3', 'verification4']) add(t[key]);
  add(t.note);
  return buildTextPdf(blocks);
}

function resolveGeneratedAt(now) {
  const value = typeof now === 'function' ? now() : now;
  const date = value instanceof Date ? value : new Date(value ?? Date.now());
  if (!Number.isFinite(date.getTime())) throw new Error('Invalid export clock.');
  return date.toISOString();
}

export async function prepareHandoverExport(db, {
  siteId, dossierId, revisionId, lang = 'it',
}, user, storage = new S3Storage(), { now = () => new Date(), exportId = randomUUID() } = {}) {
  requireUser(user);
  const site = uuid(siteId, 'siteId');
  const dossierKey = uuid(dossierId, 'dossierId');
  const requestedRevision = revisionId === undefined || revisionId === null ? null : uuid(revisionId, 'revisionId');
  if (!LANGS.includes(lang)) invalid('lang must be it or en.');

  const dossier = await db.get('SELECT * FROM handover_dossiers WHERE id = ?', dossierKey);
  if (!dossier || String(dossier.site_id).toLowerCase() !== site) {
    reject(404, 'HANDOVER_DOSSIER_NOT_FOUND', 'Handover dossier not found.');
  }
  await requireRole(db, site, user, ROLES);
  const siteRow = await db.get('SELECT id, code, name FROM sites WHERE id = ?', site);
  if (!siteRow) reject(404, 'SITE_NOT_FOUND', 'Site not found.');

  let revision;
  if (requestedRevision) {
    revision = await loadRevision(db, dossierKey, site, requestedRevision);
    if (!revision) reject(404, 'HANDOVER_REVISION_NOT_FOUND', 'Handover revision not found.');
  } else {
    if (!dossier.current_revision_id) {
      reject(409, 'HANDOVER_REVISION_NOT_PUBLISHED', 'Only a published revision can be exported.');
    }
    revision = await loadRevision(db, dossierKey, site, dossier.current_revision_id);
    if (!revision) reject(404, 'HANDOVER_REVISION_NOT_FOUND', 'Handover revision not found.');
  }
  if (revision.status === 'draft') {
    reject(409, 'HANDOVER_REVISION_NOT_PUBLISHED', 'Only a published revision can be exported.');
  }

  const rawRefs = await db.all(`SELECT id, revision_id, ref_kind, ref_id, label, ref_status, recorded_path,
      position, created_at FROM handover_revision_refs WHERE revision_id = ?
    ORDER BY ref_kind, position, id`, revision.id);
  if (rawRefs.length > MAX_EXPORT_REFS) tooLarge('refs', MAX_EXPORT_REFS);

  let restrictedRefsExcluded = 0;
  const visibleRefs = [];
  for (const ref of rawRefs) {
    let file = null;
    if (ref.ref_kind === 'document' || ref.ref_kind === 'evidence') {
      try {
        file = await attachmentRecord(db, ref.ref_id, user);
      } catch (error) {
        if (error instanceof RepositoryError && [403, 404].includes(error.status)) {
          restrictedRefsExcluded += 1;
          continue;
        }
        throw error;
      }
      if (String(file.site_id).toLowerCase() !== site) {
        restrictedRefsExcluded += 1;
        continue;
      }
    }
    visibleRefs.push({ ref, file });
  }

  const attachmentMap = new Map();
  for (const { ref, file } of visibleRefs) {
    if (!file) continue;
    let group = attachmentMap.get(file.id);
    if (!group) {
      const filename = attachmentFilename(file.filename);
      group = { file, filename, path: `attachments/${file.id}/${filename}`, refs: [] };
      attachmentMap.set(file.id, group);
    }
    group.refs.push(ref);
  }
  if (attachmentMap.size > MAX_EXPORT_ATTACHMENTS) tooLarge('attachments', MAX_EXPORT_ATTACHMENTS);
  const attachmentGroups = [...attachmentMap.values()]
    .sort((left, right) => textCompare(left.path, right.path));

  let hashValid;
  let hashStatus;
  if (restrictedRefsExcluded > 0) {
    hashValid = null;
    hashStatus = 'not_verifiable_in_selection';
  } else {
    hashValid = Boolean(revision.content_hash && revision.content_hash === handoverContentHash(revision, rawRefs));
    hashStatus = hashValid ? 'verified' : 'invalid';
  }

  const preparedAttachments = [];
  const unavailable = [];
  const attachmentStatus = new Map();
  let totalAttachmentBytes = 0;
  for (const group of attachmentGroups) {
    const remaining = MAX_EXPORT_ATTACHMENT_BYTES - totalAttachmentBytes;
    const measured = await measureAttachment(storage, group.file.storage_locator, remaining);
    const firstRef = group.refs[0];
    if (measured.missing) {
      unavailable.push({
        attachment_id: group.file.id,
        ref_kind: firstRef.ref_kind,
        ref_id: firstRef.ref_id,
        filename: group.file.filename,
        availability: 'missing',
        recorded_size: Number(group.file.size),
        recorded_content_sha256: group.file.content_sha256,
        reason: 'storage_object_not_found',
      });
      attachmentStatus.set(group.file.id, { availability: 'missing', package_path: null, integrity: null });
      continue;
    }
    totalAttachmentBytes += measured.size;
    const recordedSha = String(group.file.content_sha256 ?? '').toLowerCase();
    const recordedSize = Number(group.file.size);
    const integrity = measured.sha256 === recordedSha && measured.size === recordedSize
      ? 'verified' : 'digest_mismatch';
    const fileEntry = {
      path: group.path,
      kind: 'attachment',
      size: measured.size,
      sha256: measured.sha256,
      integrity,
      ref_kind: firstRef.ref_kind,
      ref_id: firstRef.ref_id,
      attachment_id: group.file.id,
      mime: group.file.mime,
      filename: group.file.filename,
      recorded_size: recordedSize,
      recorded_content_sha256: group.file.content_sha256,
    };
    preparedAttachments.push({ ...group, measured, integrity, fileEntry });
    attachmentStatus.set(group.file.id, {
      availability: 'included', package_path: group.path, integrity,
    });
  }

  const requirement = await db.get(
    'SELECT required_signatories FROM handover_attestation_requirements WHERE revision_id = ?', revision.id);
  const requiredSignatories = Number(requirement?.required_signatories ?? DEFAULT_REQUIRED_SIGNATORIES);
  const attestationRows = await db.all(
    'SELECT * FROM handover_attestations WHERE revision_id = ? ORDER BY position, id', revision.id);
  const attestations = attestationRows.map(row => {
    const evidence = typeof row.evidence === 'string' ? JSON.parse(row.evidence) : row.evidence;
    const record = {
      id: row.id,
      site_id: row.site_id,
      dossier_id: row.dossier_id,
      revision_id: row.revision_id,
      revision_number: Number(row.revision_number),
      revision_content_hash: row.revision_content_hash,
      position: Number(row.position),
      text: row.text,
      account_id: row.account_id,
      person_id: row.person_id,
      company_id: row.company_id ?? null,
      account_link_id: row.account_link_id,
      authority_role_id: row.authority_role_id,
      delegation_id: row.delegation_id ?? null,
      application_role: row.application_role,
      reauthenticated_at: row.reauthenticated_at,
      evidence,
      attested_at: row.attested_at,
    };
    record.attestation_hash = row.attestation_hash;
    record.hash_valid = attestationHash(record) === row.attestation_hash;
    return record;
  }).sort((left, right) => left.position - right.position || textCompare(left.id, right.id));
  const attestationSummary = {
    required_signatories: requiredSignatories,
    attested_count: attestations.length,
    complete: attestations.length >= requiredSignatories,
  };

  const decisionRows = await db.all(`SELECT * FROM release_decisions WHERE site_id = ? AND dossier_id = ?
    ORDER BY decided_at DESC, id`, site, dossierKey);
  const releaseDecisions = decisionRows.map(publicReleaseDecision);
  const eventRows = await db.all(`SELECT * FROM release_state_events WHERE site_id = ? AND dossier_id = ?
    ORDER BY created_at DESC, id DESC`, site, dossierKey);
  const releaseStateEvents = eventRows.map(publicReleaseStateEvent);

  let excludedPlaceIds;
  try { excludedPlaceIds = JSON.parse(revision.excluded_place_ids); }
  catch { excludedPlaceIds = []; }
  const revisionNumber = Number(revision.revision);
  const refsSnapshot = visibleRefs.map(({ ref, file }) => {
    const status = file ? attachmentStatus.get(file.id) : null;
    return {
      ...ref,
      position: Number(ref.position),
      package_path: status?.package_path ?? null,
      availability: status?.availability ?? null,
      integrity: status?.integrity ?? null,
    };
  });
  const dossierSnapshot = {
    site: { id: siteRow.id, code: siteRow.code, name: siteRow.name },
    dossier: {
      id: dossier.id,
      site_id: dossier.site_id,
      title: dossier.title,
      current_revision_id: dossier.current_revision_id ?? null,
      created_by_id: dossier.created_by_id ?? null,
      created_at: dossier.created_at,
      updated_at: dossier.updated_at,
    },
    revision: {
      id: revision.id,
      dossier_id: revision.dossier_id,
      revision: revisionNumber,
      supersedes_id: revision.supersedes_id ?? null,
      status: revision.status,
      title: revision.title,
      intended_use: revision.intended_use,
      excluded_place_ids: excludedPlaceIds,
      valid_until: revision.valid_until ?? null,
      completion_due: revision.completion_due ?? null,
      content_hash: revision.content_hash,
      published_by_id: revision.published_by_id ?? null,
      published_at: revision.published_at ?? null,
      created_by_id: revision.created_by_id ?? null,
      created_at: revision.created_at,
      updated_at: revision.updated_at,
      hash_valid: hashValid,
      hash_status: hashStatus,
    },
    refs: refsSnapshot,
    attestations,
    release_decisions: releaseDecisions,
    release_state_events: releaseStateEvents,
  };
  const dossierBytes = canonicalJsonBytes(dossierSnapshot);
  const dossierFile = {
    path: 'dossier.json', kind: 'snapshot', size: dossierBytes.length,
    sha256: sha256Hex(dossierBytes), integrity: 'verified',
  };

  const attestationFiles = attestations.map(attestation => {
    const path = `attestations/${String(attestation.position).padStart(3, '0')}-${attestation.id}.json`;
    const bytes = canonicalJsonBytes(attestation);
    return {
      path, bytes,
      fileEntry: {
        path, kind: 'attestation', size: bytes.length, sha256: sha256Hex(bytes), integrity: 'verified',
        attestation_id: attestation.id, position: attestation.position,
      },
    };
  });

  const pdfBytes = buildSummaryPdf({
    lang, siteRow, dossier, revision, revisionNumber, hashValid, hashStatus,
    files: [
      dossierFile,
      ...attestationFiles.map(item => item.fileEntry),
      ...preparedAttachments.map(item => item.fileEntry),
    ],
    unavailable, restrictedRefsExcluded, attestationSummary, attestations,
    releaseDecisions, releaseStateEvents,
  });
  const summaryFile = {
    path: 'summary.pdf', kind: 'pdf', size: pdfBytes.length,
    sha256: sha256Hex(pdfBytes), integrity: 'verified',
  };
  const files = [dossierFile, summaryFile, ...attestationFiles.map(item => item.fileEntry),
    ...preparedAttachments.map(item => item.fileEntry)];

  const manifest = buildExportManifest({
    siteId: site,
    dossierId: dossierKey,
    dossierTitle: dossier.title,
    revisionId: revision.id,
    revisionNumber,
    revisionStatus: revision.status,
    supersedesId: revision.supersedes_id ?? null,
    revisionContentHash: revision.content_hash,
    hashValid,
    hashStatus,
    files,
    unavailable,
    restrictedRefsExcluded,
    attestation: attestationSummary,
    releaseDecisions,
    releaseStateEvents,
  });
  const manifestBytes = canonicalJsonBytes(manifest);
  const manifestSha256 = sha256Hex(manifestBytes);
  const generatedAt = resolveGeneratedAt(now);

  try {
    await appendHandoverExport(db, {
      siteId: site,
      dossierId: dossierKey,
      revisionId: revision.id,
      revisionNumber,
      revisionContentHash: revision.content_hash,
      manifestSha256,
      lang,
      includedFiles: files.length,
      missingAttachments: unavailable.length,
      restrictedRefsExcluded,
      formatVersion: FORMAT_VERSION,
      exportId,
      at: generatedAt,
    }, user);
  } catch {
    reject(503, 'AUDIT_UNAVAILABLE', 'Export audit is unavailable.');
  }

  const entries = [
    { name: 'manifest.json', data: manifestBytes },
    { name: 'dossier.json', data: dossierBytes },
    { name: 'summary.pdf', data: pdfBytes },
    ...attestationFiles.map(item => ({ name: item.path, data: item.bytes })),
    ...preparedAttachments.map(item => ({
      name: item.path,
      size: item.measured.size,
      crc32: item.measured.crc32,
      open: async () => {
        let stream;
        try {
          stream = await storage.get(item.file.storage_locator);
        } catch (error) {
          throw storageUnavailable(error);
        }
        if (!stream || typeof stream[Symbol.asyncIterator] !== 'function') {
          if (stream && typeof stream.destroy === 'function') stream.destroy();
          throw storageUnavailable();
        }
        return verifiedAttachmentChunks(stream, item.measured);
      },
    })),
  ];

  return {
    exportId,
    generatedAt,
    manifestSha256,
    manifest,
    manifestBytes,
    dossierBytes,
    pdfBytes,
    files,
    entries,
    lang,
    revisionId: revision.id,
    revisionNumber,
    filename: `handover-dossier-${revisionNumber}-${lang}.zip`,
    includedFiles: files.length,
    missingAttachments: unavailable.length,
    restrictedRefsExcluded,
    unavailable,
    attestation: attestationSummary,
  };
}

export function exportZipChunks(prepared) {
  return zipStoreChunks(prepared.entries, {
    comment: zipComment({ exportId: prepared.exportId, generatedAt: prepared.generatedAt }),
  });
}
