-- 20260629191500 made weekly records unit-attributed and meant to retire the
-- old "one row per person and week" rule, but it used DROP CONSTRAINT and in
-- databases born from the baseline that rule is a plain unique INDEX, so it
-- survived. Saving a week failed for anyone who already had points in another
-- unit that same week. The unit-scoped unique constraint stays.
ALTER TABLE "weekly_records"
  DROP CONSTRAINT IF EXISTS "weekly_records_user_id_week_year_key";
ALTER TABLE "weekly_records"
  DROP CONSTRAINT IF EXISTS "weekly_records_user_id_week_key";

DROP INDEX IF EXISTS "weekly_records_user_id_week_year_key";
DROP INDEX IF EXISTS "weekly_records_user_id_week_key";
