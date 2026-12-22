-- The ITP link stays on the WIR register: one point can collect several WIRs
-- (failed inspection then re-inspection) and the WIR row remains the only record.
ALTER TABLE quality_wirs
  ADD COLUMN itp_point_id UUID NULL REFERENCES itp_points(id) ON DELETE RESTRICT;
CREATE INDEX quality_wirs_itp_point ON quality_wirs(itp_point_id);
