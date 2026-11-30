import { createHash, randomUUID } from 'node:crypto';
import { appendAuditEvent } from './audit.mjs';
import { moduleAllowed } from './module-access.mjs';
import { fail, invalid, requireUser, text, uuid, validateInput } from './place-asset-scope.mjs';
import { ROLES, requireRole } from './repository.mjs';
import { listAttestingAuthorities, resolveAttestingAuthority } from './site-registry.mjs';

// Only operational authority that carries execution or verification may attest
// a handover revision. Application roles alone are never sufficient.
export const ATTESTING_AUTHORITY_ROLES = ['executor', 'verifier'];
export const DEFAULT_REQUIRED_SIGNATORIES = 1;
export const MAX_REQUIRED_SIGNATORIES = 20;
export const REAUTHENTICATION_WINDOW_MS = 5 * 60 * 1000;
const hashPattern = /^[a-f0-9]{64}$/i;

const canonical = value => {
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]));
  }
  return value;
};

const sha256 = value => createHash('sha256').update(JSON.stringify(canonical(value))).digest('hex');

// The stored hash binds the attestation text to the exact revision content, the
// signatory identity, the declared authority and the server instant.
export function attestationHash(row) {
  const evidence = typeof row.evidence === 'string' ? JSON.parse(row.evidence) : row.evidence;
  return sha256({
    site_id: row.site_id,
    dossier_id: row.dossier_id,
    revision_id: row.revision_id,
    revision_number: Number(row.revision_number),
    revision_content_hash: row.revision_content_hash,
    position: Number(row.position),
    text: row.text,
    account_id: row.account_id,
    person_id: row.person_id,
    company_id: row.company_id,
    account_link_id: row.account_link_id,
    authority_role_id: row.authority_role_id,
    delegation_id: row.delegation_id,
    application_role: row.application_role,
    reauthenticated_at: row.reauthenticated_at,
    evidence,
    attested_at: row.attested_at,
  });
}

function publicAttestation(row) {
  const evidence = typeof row.evidence === 'string' ? JSON.parse(row.evidence) : row.evidence;
  return {
    id: row.id,
    position: Number(row.position),
    text: row.text,
    attested_at: row.attested_at,
    attestation_hash: row.attestation_hash,
    hash_valid: attestationHash(row) === row.attestation_hash,
    authority_role: evidence.authority?.role ?? null,
    delegation_id: row.delegation_id ?? null,
    application_role: row.application_role,
    person: evidence.person ?? null,
    holder: evidence.holder ?? null,
    delegation: evidence.delegation ?? null,
    reauthenticated_at: row.reauthenticated_at,
  };
}

async function revisionRecord(db, revisionId, siteId, user, dossierId) {
  const row = await db.get(`SELECT revision.*, dossier.site_id AS site_id
    FROM handover_dossier_revisions AS revision
    JOIN handover_dossiers AS dossier ON dossier.id = revision.dossier_id
    WHERE revision.id = ?`, revisionId);
  if (!row) fail(404, 'HANDOVER_REVISION_NOT_FOUND', 'Handover revision not found.');
  if (row.site_id !== siteId) {
    const member = await db.get('SELECT 1 FROM accessible_site_members WHERE site_id = ? AND user_id = ?',
      row.site_id, user.id);
    if (member) fail(422, 'CROSS_SITE_REFERENCE', 'The handover revision belongs to a different site.');
    fail(404, 'HANDOVER_REVISION_NOT_FOUND', 'Handover revision not found.');
  }
  if (dossierId && row.dossier_id !== dossierId) {
    fail(404, 'HANDOVER_REVISION_NOT_FOUND', 'Handover revision not found.');
  }
  return row;
}

async function affiliationCompany(db, site, personId, at) {
  return await db.get(`SELECT company.id, company.name FROM registry_affiliations AS affiliation
    JOIN registry_companies AS company ON company.site_id = affiliation.site_id AND company.id = affiliation.company_id
    WHERE affiliation.site_id = ? AND affiliation.person_id = ? AND affiliation.revoked_at IS NULL
      AND affiliation.valid_from <= ? AND (affiliation.valid_to IS NULL OR affiliation.valid_to > ?)
    ORDER BY affiliation.valid_from DESC, company.id LIMIT 1`, site, personId, at, at);
}

async function loadSet(db, { site, user, row }) {
  const requirement = await db.get(
    'SELECT required_signatories FROM handover_attestation_requirements WHERE revision_id = ?', row.id);
  const rows = await db.all('SELECT * FROM handover_attestations WHERE revision_id = ? ORDER BY position', row.id);
  const required = Number(requirement?.required_signatories ?? DEFAULT_REQUIRED_SIGNATORIES);
  // Distinct signatories are counted by person, not by account link: a revoked
  // and recreated link belongs to the same signatory.
  const attestedPersons = new Set(rows.map(attestation => attestation.person_id));
  // The register keeps requiring module access; without it only the recorded
  // historical attestations are visible.
  const authorities = await moduleAllowed(db, site, user, 'registry') && row.status === 'published'
    ? (await listAttestingAuthorities(db, { siteId: site, user, roles: ATTESTING_AUTHORITY_ROLES }))
      .filter(item => !attestedPersons.has(item.personId))
    : [];
  return {
    revision_id: row.id,
    dossier_id: row.dossier_id,
    revision_number: Number(row.revision),
    revision_status: row.status,
    revision_content_hash: row.content_hash,
    required_signatories: required,
    attested_count: rows.length,
    complete: rows.length >= required,
    attestations: rows.map(publicAttestation),
    authorities,
  };
}

export async function getAttestationSet(db, { siteId, dossierId, revisionId }, user) {
  requireUser(user);
  const site = uuid(siteId, 'siteId');
  const dossier = uuid(dossierId, 'dossierId');
  const revision = uuid(revisionId, 'revisionId');
  const row = await revisionRecord(db, revision, site, user, dossier);
  await requireRole(db, site, user, ROLES);
  return await loadSet(db, { site, user, row });
}

export async function setAttestationRequirement(db, dossierId, revisionId, input, user, { siteId } = {}) {
  requireUser(user);
  validateInput(input, ['requiredSignatories']);
  const required = input.requiredSignatories;
  if (!Number.isSafeInteger(required) || required < DEFAULT_REQUIRED_SIGNATORIES || required > MAX_REQUIRED_SIGNATORIES) {
    invalid(`requiredSignatories must be an integer between ${DEFAULT_REQUIRED_SIGNATORIES} and ${MAX_REQUIRED_SIGNATORIES}.`);
  }
  const site = uuid(siteId, 'siteId');
  const dossier = uuid(dossierId, 'dossierId');
  const revision = uuid(revisionId, 'revisionId');
  await revisionRecord(db, revision, site, user, dossier);
  await requireRole(db, site, user, ['owner', 'editor']);
  return await db.transaction(async tx => {
    await requireRole(tx, site, user, ['owner', 'editor']);
    await tx.run('UPDATE sites SET id = id WHERE id = ?', site);
    await requireRole(tx, site, user, ['owner', 'editor']);
    const row = await revisionRecord(tx, revision, site, user, dossier);
    if (row.status === 'superseded') {
      fail(409, 'ATTESTATION_REVISION_SUPERSEDED', 'A superseded revision keeps its recorded requirement.');
    }
    const existing = await tx.get('SELECT COUNT(*) AS count FROM handover_attestations WHERE revision_id = ?', revision);
    if (Number(existing.count) > 0) {
      fail(409, 'ATTESTATION_REQUIREMENT_LOCKED',
        'The requirement cannot change once the revision carries attestations.');
    }
    const now = new Date().toISOString();
    const prior = await tx.get('SELECT * FROM handover_attestation_requirements WHERE revision_id = ?', revision);
    if (prior) {
      await tx.get(`UPDATE handover_attestation_requirements SET required_signatories = ?, updated_by_id = ?,
        updated_at = ? WHERE revision_id = ? RETURNING *`, required, user.id, now, revision);
    } else {
      await tx.get(`INSERT INTO handover_attestation_requirements
        (revision_id, site_id, required_signatories, created_by_id, created_at, updated_by_id, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING *`, revision, site, required, user.id, now, user.id, now);
    }
    await appendAuditEvent(tx, {
      entityType: 'handover_revision', action: 'update', before: row,
      after: { ...row, attestation_requirement: { required_signatories: required } },
      actor: user.id, at: now, note: 'Attestation requirement updated.',
    });
    return await loadSet(tx, { site, user, row });
  });
}

export async function createAttestation(db, revisionId, input, user, {
  siteId, dossierId, key, requestHash,
} = {}) {
  requireUser(user);
  validateInput(input, ['authorityRoleId', 'delegationId', 'text', 'revisionContentHash']);
  const site = uuid(siteId, 'siteId');
  const dossier = uuid(dossierId, 'dossierId');
  const revision = uuid(revisionId, 'revisionId');
  const authorityRoleId = uuid(input.authorityRoleId, 'authorityRoleId');
  const delegationId = input.delegationId == null ? null : uuid(input.delegationId, 'delegationId');
  const attestationText = text(input.text, 'text', { max: 5000 });
  const contentHash = text(input.revisionContentHash, 'revisionContentHash', { max: 64 }).toLowerCase();
  if (!hashPattern.test(contentHash)) invalid('revisionContentHash must be a SHA-256 digest.');
  await revisionRecord(db, revision, site, user, dossier);
  await requireRole(db, site, user, ROLES);
  const route = `POST /api/sites/${site}/handover/dossiers/${dossier}/revisions/${revision}/attestations`;
  const receipt = key === undefined ? null : 'attestation:' + createHash('sha256')
    .update(JSON.stringify([site, user.id, uuid(key, 'Idempotency-Key')])).digest('hex');
  return await db.transaction(async tx => {
    await requireRole(tx, site, user, ROLES);
    await tx.run('UPDATE sites SET id = id WHERE id = ?', site);
    await requireRole(tx, site, user, ROLES);
    const now = new Date().toISOString();
    const row = await revisionRecord(tx, revision, site, user, dossier);
    if (row.status === 'draft') {
      fail(409, 'ATTESTATION_REVISION_NOT_PUBLISHED', 'Only a published revision can be attested.');
    }
    if (row.status === 'superseded') {
      fail(409, 'ATTESTATION_REVISION_SUPERSEDED', 'Attest the current published revision instead.');
    }
    if (row.content_hash !== contentHash) {
      fail(409, 'ATTESTATION_REVISION_CHANGED', 'The revision content changed; reload the revision before attesting.');
    }
    // Re-checked before any replay: a retry cannot confer revoked authority.
    const authority = await resolveAttestingAuthority(tx, {
      siteId: site, user, authorityRoleId, delegationId, at: now, roles: ATTESTING_AUTHORITY_ROLES,
    });
    if (receipt) {
      const prior = await tx.get('SELECT route, request_hash, body FROM idempotency_keys WHERE key = ?', receipt);
      if (prior) {
        if (prior.route !== route || prior.request_hash !== requestHash) {
          fail(409, 'IDEMPOTENCY_KEY_REUSED', 'Idempotency key was already used for another request.');
        }
        return JSON.parse(prior.body);
      }
    }
    const session = await tx.get(`SELECT reauthenticated_at FROM sessions WHERE id = ? AND user_id = ?
      AND revoked_at IS NULL AND expires_at > ?`, user.session_id, user.id, now);
    const reauthenticatedAt = session?.reauthenticated_at
      ? new Date(session.reauthenticated_at).toISOString() : null;
    if (!reauthenticatedAt || Date.parse(now) - Date.parse(reauthenticatedAt) > REAUTHENTICATION_WINDOW_MS) {
      fail(401, 'REAUTHENTICATION_REQUIRED', 'Confirm the account password before attesting.');
    }
    const requirement = await tx.get(
      'SELECT required_signatories FROM handover_attestation_requirements WHERE revision_id = ?', revision);
    const required = Number(requirement?.required_signatories ?? DEFAULT_REQUIRED_SIGNATORIES);
    const existing = await tx.get('SELECT COUNT(*) AS count FROM handover_attestations WHERE revision_id = ?', revision);
    if (Number(existing.count) >= required) {
      fail(409, 'ATTESTATION_SET_COMPLETE', 'The required number of attestations has been reached.');
    }
    // Identity is the person, not the current account link: revoking and
    // recreating a link cannot create a second attestation for the same person.
    if (await tx.get('SELECT 1 FROM handover_attestations WHERE revision_id = ? AND person_id = ?',
      revision, authority.actor.personId)) {
      fail(409, 'ATTESTATION_DUPLICATE', 'This person has already attested this revision.');
    }
    const company = await affiliationCompany(tx, site, authority.actor.personId, now);
    const evidence = {
      account: { id: user.id, name: user.name },
      applicationRole: authority.actor.applicationRole,
      person: {
        id: authority.actor.personId,
        label: authority.actor.label,
        company: company ? { id: company.id, label: company.name } : null,
      },
      authority: {
        role: authority.grant.role,
        revision: Number(authority.grant.revision),
        validFrom: new Date(authority.grant.valid_from).toISOString(),
        validTo: new Date(authority.grant.valid_to).toISOString(),
      },
      holder: { personId: authority.holder.personId, label: authority.holder.label },
      actor: {
        personId: authority.actor.personId,
        label: authority.actor.label,
        accountLinkId: authority.actor.accountLinkId,
      },
      delegation: authority.delegation ? {
        id: authority.delegation.id,
        revision: Number(authority.delegation.revision),
        validFrom: new Date(authority.delegation.valid_from).toISOString(),
        validTo: new Date(authority.delegation.valid_to).toISOString(),
      } : null,
      reauthenticatedAt,
    };
    const attestation = {
      id: randomUUID(),
      site_id: site,
      dossier_id: row.dossier_id,
      revision_id: revision,
      revision_number: Number(row.revision),
      revision_content_hash: row.content_hash,
      position: Number(existing.count) + 1,
      text: attestationText,
      account_id: user.id,
      person_id: authority.actor.personId,
      company_id: company?.id ?? null,
      account_link_id: authority.link.id,
      authority_role_id: authority.grant.id,
      delegation_id: authority.delegation?.id ?? null,
      application_role: authority.actor.applicationRole,
      reauthenticated_at: reauthenticatedAt,
      evidence: JSON.stringify(evidence),
      attested_at: now,
    };
    attestation.attestation_hash = attestationHash(attestation);
    const inserted = await tx.get(`INSERT INTO handover_attestations
      (id, site_id, dossier_id, revision_id, revision_number, revision_content_hash, position, text,
       account_id, person_id, company_id, account_link_id, authority_role_id, delegation_id,
       application_role, reauthenticated_at, evidence, attestation_hash, attested_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING *`,
    attestation.id, attestation.site_id, attestation.dossier_id, attestation.revision_id,
    attestation.revision_number, attestation.revision_content_hash, attestation.position, attestation.text,
    attestation.account_id, attestation.person_id, attestation.company_id, attestation.account_link_id,
    attestation.authority_role_id, attestation.delegation_id, attestation.application_role,
    attestation.reauthenticated_at, attestation.evidence, attestation.attestation_hash, attestation.attested_at);
    await appendAuditEvent(tx, {
      entityType: 'handover_attestation', action: 'create', after: inserted, actor: user.id, at: now,
    });
    const result = await loadSet(tx, { site, user, row });
    if (receipt) {
      await tx.run(`INSERT INTO idempotency_keys (key, route, request_hash, status, body, created_at)
        VALUES (?, ?, ?, ?, ?, ?)`, receipt, route, requestHash, 201, JSON.stringify(result), now);
    }
    return result;
  });
}
