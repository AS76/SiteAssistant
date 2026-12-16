-- D5 module preset default.
--
-- New sites default to the minimal preset (DEFAULT_MODULE_PRESET in
-- server/module-access.mjs) and store it explicitly when created. Existing
-- sites predate that choice and had the pre-preset default: every module
-- except the strict ones. Backfill only NULL rows to 'standard' so that
-- default is preserved non-retroactively; rows that already explicitly chose
-- minimal, standard or full stay untouched. No member_module_access row is
-- modified.
UPDATE sites SET module_preset = 'standard' WHERE module_preset IS NULL;
