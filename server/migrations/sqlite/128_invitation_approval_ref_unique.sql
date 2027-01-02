-- F-04 R2: an approval reference identifies one approval act, so a non-null
-- approval_ref may belong to at most one invitation request, globally.
-- Multiple NULL approval_ref values stay allowed (requests not yet
-- approved); approver_ref remains free text and is not constrained.
-- Additive only: a database that already holds duplicate non-null
-- approval_ref values must have them reconciled before this migration.
CREATE UNIQUE INDEX invitation_requests_approval_ref_unique
  ON invitation_requests (approval_ref)
  WHERE approval_ref IS NOT NULL;
