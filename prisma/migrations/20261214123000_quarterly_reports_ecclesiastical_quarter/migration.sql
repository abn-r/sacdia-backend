-- Migration: quarterly_reports_ecclesiastical_quarter
-- Created: 2026-12-14
-- Description: Quarters count from the start of the ecclesiastical year
--   (Q1 = the first three months from start_date), not from January.
--   quarterly_reports gets ecclesiastical_year_id and its unique key becomes
--   (club_section_id, ecclesiastical_year_id, quarter). `year` stays as the
--   calendar year of the quarter's first month, for display only.
--   quarterly_reports and annual_reports get recalculated_at / recalculated_by
--   ("Recalculated on ...").
-- PRECONDITION: the four read-only checks of the implementation plan §2.4 must
--   return zero rows (12-month years that start on day 1, no gaps, every
--   existing quarter maps to exactly one year on a quarter boundary). With
--   Jan-Dec years every existing calendar quarter maps 1:1 to the same
--   ecclesiastical quarter.
-- NOTE: Apply manually via psql on each Neon branch — Neon shadow DB is disabled.
-- Idempotent: ADD COLUMN IF NOT EXISTS, guarded constraints, the backfill only touches NULLs.

ALTER TABLE "quarterly_reports" ADD COLUMN IF NOT EXISTS "ecclesiastical_year_id" INTEGER;

-- The calendar key goes first: renumbering the quarters of a year that does
-- not start in January could collide with it row by row.
DROP INDEX IF EXISTS "quarterly_reports_club_section_id_year_quarter_key";

UPDATE "quarterly_reports" q
SET "ecclesiastical_year_id" = ey."year_id",
    "quarter" = (
      (extract(year FROM age(make_date(q."year", (q."quarter" - 1) * 3 + 1, 1), ey."start_date")) * 12
       + extract(month FROM age(make_date(q."year", (q."quarter" - 1) * 3 + 1, 1), ey."start_date")))::int / 3
    ) + 1
FROM "ecclesiastical_years" ey
WHERE q."ecclesiastical_year_id" IS NULL
  AND make_date(q."year", (q."quarter" - 1) * 3 + 1, 1) BETWEEN ey."start_date" AND ey."end_date";

ALTER TABLE "quarterly_reports" ALTER COLUMN "ecclesiastical_year_id" SET NOT NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'fk_quarterly_reports_ecclesiastical_year'
      AND conrelid = 'quarterly_reports'::regclass
  ) THEN
    ALTER TABLE "quarterly_reports"
      ADD CONSTRAINT "fk_quarterly_reports_ecclesiastical_year"
      FOREIGN KEY ("ecclesiastical_year_id") REFERENCES "ecclesiastical_years"("year_id")
      ON DELETE NO ACTION ON UPDATE NO ACTION;
  END IF;
END
$$;

CREATE UNIQUE INDEX IF NOT EXISTS "quarterly_reports_club_section_id_ecclesiastical_year_id_quarter_key"
  ON "quarterly_reports" ("club_section_id", "ecclesiastical_year_id", "quarter");

DROP INDEX IF EXISTS "idx_quarterly_reports_year_quarter";
CREATE INDEX IF NOT EXISTS "idx_quarterly_reports_eyear_quarter"
  ON "quarterly_reports" ("ecclesiastical_year_id", "quarter");

DROP INDEX IF EXISTS "idx_quarterly_reports_club_period";
CREATE INDEX IF NOT EXISTS "idx_quarterly_reports_club_eyear_quarter"
  ON "quarterly_reports" ("club_id", "ecclesiastical_year_id", "quarter");

ALTER TABLE "quarterly_reports" ADD COLUMN IF NOT EXISTS "recalculated_at" TIMESTAMPTZ(6);
ALTER TABLE "quarterly_reports" ADD COLUMN IF NOT EXISTS "recalculated_by" UUID;
ALTER TABLE "annual_reports" ADD COLUMN IF NOT EXISTS "recalculated_at" TIMESTAMPTZ(6);
ALTER TABLE "annual_reports" ADD COLUMN IF NOT EXISTS "recalculated_by" UUID;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'fk_quarterly_reports_recalculated_by'
      AND conrelid = 'quarterly_reports'::regclass
  ) THEN
    ALTER TABLE "quarterly_reports"
      ADD CONSTRAINT "fk_quarterly_reports_recalculated_by"
      FOREIGN KEY ("recalculated_by") REFERENCES "users"("user_id")
      ON DELETE NO ACTION ON UPDATE NO ACTION;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'fk_annual_reports_recalculated_by'
      AND conrelid = 'annual_reports'::regclass
  ) THEN
    ALTER TABLE "annual_reports"
      ADD CONSTRAINT "fk_annual_reports_recalculated_by"
      FOREIGN KEY ("recalculated_by") REFERENCES "users"("user_id")
      ON DELETE NO ACTION ON UPDATE NO ACTION;
  END IF;
END
$$;
