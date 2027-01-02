// Shared fixture for suites that emit invitations through
// POST /api/admin/invitations. The route issues only from an approved ledger
// request (F-04 B1), so every emission needs one: this helper walks a request
// through create -> verify -> approve and returns its id.
//
// The ledger keeps one live request per subject email, so an earlier live
// request for the same email is reused when it is still approved for the same
// scope, and retired (denied) otherwise, before a new one is created.
import { randomUUID } from 'node:crypto';
import * as governance from '../../server/invitation-governance.mjs';

const KEY_ID = 'test';
const LIVE_STATUSES = ['requested', 'verified', 'approved', 'issued', 'activated', 'suspended'];

// 32 hex characters: the module's minimum key material for the subject HMAC.
process.env[`INVITATION_LEDGER_HMAC_KEY_${KEY_ID}`] ??= 'ab'.repeat(32);

// The scope the emission route derives from the invitation fields: the
// lowercased site id and the role, or no site at all.
export function ledgerScope(fields = {}) {
  const siteId = fields?.cantiere_id?.toLowerCase?.() ?? null;
  return siteId ? { site_id: siteId, site_role: fields?.role ?? null } : {};
}

export async function approvedRequest(db, email, fields = {}) {
  const scope = ledgerScope(fields);
  const hmac = governance.subjectEmailHmac(email, KEY_ID);
  const live = await db.all(`SELECT id, status, site_id, site_role FROM invitation_requests
    WHERE subject_email_hmac = ? AND status IN (${LIVE_STATUSES.map(() => '?').join(',')})`, hmac, ...LIVE_STATUSES);
  for (const row of live) {
    if (row.status === 'approved' && row.site_id === (scope.site_id ?? null) && row.site_role === (scope.site_role ?? null)) {
      return row.id;
    }
    await governance.denyInvitationRequest(db, row.id, { reason: 'superseded by a later synthetic emission' });
  }
  const created = await governance.createInvitationRequest(db, {
    email,
    requester_ref: 'owner-1',
    subject_organisation: 'Synthetic organisation',
    purpose: 'Synthetic purpose',
    hmacKeyId: KEY_ID,
    ...scope,
  });
  await governance.verifyInvitationRequest(db, created.id);
  // approval_ref is globally unique (migration 128): every new approval
  // needs a fresh synthetic ref, even when an earlier request is retired.
  await governance.approveInvitationRequest(db, created.id, { approver_ref: 'approver-1', approval_ref: `approval-${randomUUID()}` });
  return created.id;
}
