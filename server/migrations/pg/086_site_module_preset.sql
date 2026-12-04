-- Site-level module access preset.
--
-- A preset supplies defaults only. member_module_access keeps the explicit
-- per-member decisions, so choosing a preset never rewrites an existing grant
-- or denial. NULL keeps the defaults introduced by 023 (every module except
-- the strict ones) for sites that never select a preset.
ALTER TABLE sites ADD COLUMN module_preset TEXT
  CONSTRAINT sites_module_preset_check CHECK (module_preset IN ('minimal', 'standard', 'full'));
