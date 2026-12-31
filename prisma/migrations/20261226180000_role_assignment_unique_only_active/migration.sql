-- The rule "same person, role, section, year and start date only once" also
-- counted ended rows. Removing someone by mistake and assigning them again the
-- same day failed with a duplicate error, and so did re-enrolling a removed
-- member, whose row starts on the first day of the year. Ended rows are
-- history: only live rows must be unique.
ALTER TABLE "club_role_assignments"
  DROP CONSTRAINT IF EXISTS "club_role_assignment_unique";
DROP INDEX IF EXISTS "club_role_assignment_unique";

CREATE UNIQUE INDEX "club_role_assignment_unique"
  ON "club_role_assignments"
  ("user_id", "role_id", "club_section_id", "ecclesiastical_year_id", "start_date")
  WHERE active = true;
