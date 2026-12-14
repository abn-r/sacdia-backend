-- Migration: monthly_reports_delivered_via
-- Created: 2026-12-14
-- Description: How a submitted monthly report was delivered:
--   'cut'      - the automatic delivery at the monthly cut (submitted_by NULL);
--   'year_end' - the year-end closing delivered it;
--   'manual'   - a territorial admin used "Generate and deliver now" on a late report;
--   'user'     - a club officer submitted it (legacy flow).
-- Backfill: submitted rows with submitted_by NULL -> 'cut'; with submitted_by -> 'user'.
--   Reports delivered by past year-end closings cannot be told apart from the
--   cut: they stay 'cut'.
-- NOTE: Apply manually via psql on each Neon branch — Neon shadow DB is disabled.
-- Idempotent: ADD COLUMN IF NOT EXISTS, guarded CHECK, the backfill only touches NULLs.

ALTER TABLE "monthly_reports" ADD COLUMN IF NOT EXISTS "delivered_via" VARCHAR(16);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'monthly_reports_delivered_via_check'
      AND conrelid = 'monthly_reports'::regclass
  ) THEN
    ALTER TABLE "monthly_reports"
      ADD CONSTRAINT "monthly_reports_delivered_via_check"
      CHECK ("delivered_via" IS NULL OR "delivered_via" IN ('cut', 'year_end', 'manual', 'user'));
  END IF;
END
$$;

UPDATE "monthly_reports"
SET "delivered_via" = CASE WHEN "submitted_by" IS NULL THEN 'cut' ELSE 'user' END
WHERE "status" = 'submitted' AND "delivered_via" IS NULL;
