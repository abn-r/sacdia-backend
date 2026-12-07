-- Migration: periodic_reports_per_section
-- Created: 2026-12-07
-- Description: Quarterly and annual reports become one report per club section
--   (was one per club). Adds club_section_id (NOT NULL, FK to club_sections) and
--   moves the unique keys to (club_section_id, year, quarter) and
--   (club_section_id, ecclesiastical_year_id). club_id stays as a derived column
--   (club_sections.main_club_id), indexed for the club-level lists.
-- Design: docs/plans/informes-periodicos-por-seccion.md
-- NOTE: Apply manually via psql on each Neon branch — Neon shadow DB is disabled.
-- NOTE: Destructive on purpose. The product is not in production and a consolidated
--   computed_data cannot be split faithfully per section. Every row is deleted and
--   regenerated afterwards with scripts/regenerate-periodic-reports.ts.
-- Idempotent: safe to run more than once (rows are deleted only on the first run).

-- =============================================
-- Existing reports (club-wide) cannot be mapped to a section
-- =============================================

-- Only on the first run: once club_section_id exists the rows are already
-- per-section (possibly regenerated) and must be kept.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'quarterly_reports' AND column_name = 'club_section_id'
  ) THEN
    DELETE FROM "quarterly_reports";
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'annual_reports' AND column_name = 'club_section_id'
  ) THEN
    DELETE FROM "annual_reports";
  END IF;
END $$;

-- =============================================
-- TABLE: quarterly_reports
-- =============================================

ALTER TABLE "quarterly_reports"
  ADD COLUMN IF NOT EXISTS "club_section_id" INTEGER NOT NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'fk_quarterly_reports_club_section'
  ) THEN
    ALTER TABLE "quarterly_reports"
      ADD CONSTRAINT "fk_quarterly_reports_club_section"
      FOREIGN KEY ("club_section_id") REFERENCES "club_sections"("club_section_id")
      ON DELETE NO ACTION ON UPDATE NO ACTION;
  END IF;
END $$;

DROP INDEX IF EXISTS "quarterly_reports_club_id_year_quarter_key";

CREATE UNIQUE INDEX IF NOT EXISTS "quarterly_reports_club_section_id_year_quarter_key"
  ON "quarterly_reports"("club_section_id", "year", "quarter");

CREATE INDEX IF NOT EXISTS "idx_quarterly_reports_club_period"
  ON "quarterly_reports"("club_id", "year", "quarter");

-- =============================================
-- TABLE: annual_reports
-- =============================================

ALTER TABLE "annual_reports"
  ADD COLUMN IF NOT EXISTS "club_section_id" INTEGER NOT NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'fk_annual_reports_club_section'
  ) THEN
    ALTER TABLE "annual_reports"
      ADD CONSTRAINT "fk_annual_reports_club_section"
      FOREIGN KEY ("club_section_id") REFERENCES "club_sections"("club_section_id")
      ON DELETE NO ACTION ON UPDATE NO ACTION;
  END IF;
END $$;

DROP INDEX IF EXISTS "annual_reports_club_id_ecclesiastical_year_id_key";

CREATE UNIQUE INDEX IF NOT EXISTS "annual_reports_club_section_id_ecclesiastical_year_id_key"
  ON "annual_reports"("club_section_id", "ecclesiastical_year_id");

CREATE INDEX IF NOT EXISTS "idx_annual_reports_club_year"
  ON "annual_reports"("club_id", "ecclesiastical_year_id");
