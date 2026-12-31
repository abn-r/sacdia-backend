-- Migration: member_of_month_evaluations
-- Created: 2026-12-14
-- Description: One row per club section and month that the Member of the month
--   evaluation already ran for, with or without winners. The monthly cron
--   resumes from it (it only evaluates sections without a row for the month),
--   and the panel tells "no points" (evaluated, no winner) apart from "not
--   evaluated".
-- Backfill: one 'auto' row per section and month that already has winners,
--   evaluated_at = the earliest member_of_month.created_at of that month.
--   Months before this migration with no winners have no row: the coverage
--   endpoint infers them as "none".
-- NOTE: Apply manually via psql on each Neon branch — Neon shadow DB is disabled.
-- Idempotent: CREATE ... IF NOT EXISTS, the backfill skips existing rows.

CREATE TABLE IF NOT EXISTS "member_of_month_evaluations" (
  "member_of_month_evaluation_id" SERIAL PRIMARY KEY,
  "club_section_id" INTEGER NOT NULL,
  "year" INTEGER NOT NULL,
  "month" INTEGER NOT NULL,
  "evaluated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "source" VARCHAR(16) NOT NULL,
  "evaluated_by" UUID,
  "winners_count" INTEGER NOT NULL DEFAULT 0,
  "top_points" INTEGER,
  CONSTRAINT "member_of_month_evaluations_month_check" CHECK ("month" BETWEEN 1 AND 12),
  CONSTRAINT "member_of_month_evaluations_source_check" CHECK ("source" IN ('auto', 'manual', 'year_end')),
  CONSTRAINT "fk_member_of_month_evaluations_section"
    FOREIGN KEY ("club_section_id") REFERENCES "club_sections"("club_section_id")
    ON DELETE NO ACTION ON UPDATE NO ACTION,
  CONSTRAINT "fk_member_of_month_evaluations_evaluated_by"
    FOREIGN KEY ("evaluated_by") REFERENCES "users"("user_id")
    ON DELETE NO ACTION ON UPDATE NO ACTION
);

CREATE UNIQUE INDEX IF NOT EXISTS "member_of_month_evaluations_club_section_id_year_month_key"
  ON "member_of_month_evaluations" ("club_section_id", "year", "month");

CREATE INDEX IF NOT EXISTS "idx_member_of_month_evaluations_period"
  ON "member_of_month_evaluations" ("year", "month");

INSERT INTO "member_of_month_evaluations"
  ("club_section_id", "year", "month", "evaluated_at", "source", "winners_count", "top_points")
SELECT m."club_section_id", m."year", m."month", min(m."created_at"), 'auto',
       count(*)::int, max(m."total_points")
FROM "member_of_month" m
GROUP BY m."club_section_id", m."year", m."month"
ON CONFLICT ("club_section_id", "year", "month") DO NOTHING;
