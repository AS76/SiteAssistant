-- H3-6d: exclude the structured medical certification category from the initial release.
--
-- The Fitness module no longer accepts 'medical' certifications. Existing rows
-- with category 'medical' are preserved in place and hidden by the API
-- (server/certifications.mjs), so nothing here deletes or rewrites data. The
-- triggers refuse only new writes that would set the category to 'medical';
-- updates that do not touch the category (the module's soft delete, for
-- example) and updates that move a legacy row to an allowed category keep
-- working, so unrelated migrations are unaffected.
--
-- There is deliberately no CHECK constraint rebuild: a database that already
-- holds 'medical' rows must not fail the migration, and those rows must stay
-- readable for future, separately approved handling.
CREATE OR REPLACE FUNCTION employee_certifications_category_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.category = 'medical' THEN
    RAISE EXCEPTION 'employee_certifications.category cannot be medical';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER employee_certifications_medical_insert_guard
BEFORE INSERT ON employee_certifications
FOR EACH ROW EXECUTE FUNCTION employee_certifications_category_guard();

CREATE TRIGGER employee_certifications_medical_update_guard
BEFORE UPDATE OF category ON employee_certifications
FOR EACH ROW EXECUTE FUNCTION employee_certifications_category_guard();
