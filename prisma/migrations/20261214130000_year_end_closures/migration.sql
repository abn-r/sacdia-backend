-- Migration: year_end_closures
-- Created: 2026-12-14
-- Description: The automatic ecclesiastical-year closing.
--   1. year_end_closures: one row per closed (or closing) year. The daily
--      closing cron writes it with actor 'system': status, per-step state
--      (attempts, figures, failures) in `steps`, totals for the history list,
--      and when the year that covers E + 1 was activated.
--   2. annual_folder_section_status_enum gains CLOSED_YEAR: the final state of
--      a folder section that nobody evaluated before the year closed (kept
--      apart from a human REJECTED).
--   3. field_payment_orders.cancel_reason: why an order was cancelled.
--      'year_end' = an unpaid order cancelled by the closing;
--      'year_end_unreviewed_proof' = an order whose proof nobody reviewed
--      (the proof is kept; the field settles it outside the system).
-- Backfill: one 'completed' closure per year that already ended and is no
--   longer active, with actor 'user' (closed by the old manual button),
--   finished_at = the latest club_enrollments.closed_at of the year (or the
--   start of E + 1 when none), and the counted totals. "Previous closings"
--   is not empty and the cron does not close those years again.
-- NOTE: Apply manually via psql on each Neon branch — Neon shadow DB is disabled.
--   ALTER TYPE ... ADD VALUE cannot run inside a transaction block on old
--   PostgreSQL versions; Neon (PostgreSQL 16) accepts it.
-- Idempotent: IF NOT EXISTS everywhere, guarded CHECKs, the backfill skips
--   existing rows.

CREATE TABLE IF NOT EXISTS "year_end_closures" (
  "year_id" INTEGER PRIMARY KEY,
  "status" VARCHAR(16) NOT NULL,
  "actor_kind" VARCHAR(24) NOT NULL DEFAULT 'system',
  "started_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "finished_at" TIMESTAMPTZ(6),
  "steps" JSONB NOT NULL DEFAULT '[]'::jsonb,
  "totals" JSONB,
  "next_year_id" INTEGER,
  "next_year_activated_at" TIMESTAMPTZ(6),
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  "modified_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "year_end_closures_status_check"
    CHECK ("status" IN ('running', 'completed', 'failed')),
  CONSTRAINT "year_end_closures_actor_kind_check"
    CHECK ("actor_kind" IN ('system', 'user')),
  CONSTRAINT "fk_year_end_closures_year"
    FOREIGN KEY ("year_id") REFERENCES "ecclesiastical_years"("year_id")
    ON DELETE NO ACTION ON UPDATE NO ACTION,
  CONSTRAINT "fk_year_end_closures_next_year"
    FOREIGN KEY ("next_year_id") REFERENCES "ecclesiastical_years"("year_id")
    ON DELETE NO ACTION ON UPDATE NO ACTION
);

CREATE INDEX IF NOT EXISTS "idx_year_end_closures_status"
  ON "year_end_closures" ("status");

ALTER TYPE "annual_folder_section_status_enum" ADD VALUE IF NOT EXISTS 'CLOSED_YEAR';

ALTER TABLE "field_payment_orders" ADD COLUMN IF NOT EXISTS "cancel_reason" VARCHAR(48);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'field_payment_orders_cancel_reason_check'
      AND conrelid = 'field_payment_orders'::regclass
  ) THEN
    ALTER TABLE "field_payment_orders"
      ADD CONSTRAINT "field_payment_orders_cancel_reason_check"
      CHECK ("cancel_reason" IS NULL OR "cancel_reason" IN ('year_end', 'year_end_unreviewed_proof'));
  END IF;
END
$$;

INSERT INTO "year_end_closures"
  ("year_id", "status", "actor_kind", "started_at", "finished_at", "steps", "totals")
SELECT
  ey."year_id",
  'completed',
  'user',
  COALESCE(closed."closed_at", (ey."end_date" + 1)::timestamp AT TIME ZONE 'America/Mexico_City'),
  COALESCE(closed."closed_at", (ey."end_date" + 1)::timestamp AT TIME ZONE 'America/Mexico_City'),
  '[]'::jsonb,
  jsonb_build_object(
    'enrollments', COALESCE(closed."enrollments", 0),
    'folders', COALESCE(folders."folders", 0),
    'reports_delivered', COALESCE(reports."delivered", 0),
    'undelivered', COALESCE(reports."undelivered", 0)
  )
FROM "ecclesiastical_years" ey
LEFT JOIN LATERAL (
  SELECT max(ce."closed_at") AS "closed_at", count(*)::int AS "enrollments"
  FROM "club_enrollments" ce
  WHERE ce."ecclesiastical_year_id" = ey."year_id"
) closed ON true
LEFT JOIN LATERAL (
  SELECT count(*)::int AS "folders"
  FROM "annual_folders" af
  JOIN "club_enrollments" ce ON ce."club_enrollment_id" = af."club_enrollment_id"
  WHERE ce."ecclesiastical_year_id" = ey."year_id"
) folders ON true
LEFT JOIN LATERAL (
  SELECT
    count(*) FILTER (WHERE mr."status" = 'submitted')::int AS "delivered",
    count(*) FILTER (WHERE mr."status" <> 'submitted')::int AS "undelivered"
  FROM "monthly_reports" mr
  JOIN "club_enrollments" ce ON ce."club_enrollment_id" = mr."club_enrollment_id"
  WHERE ce."ecclesiastical_year_id" = ey."year_id"
) reports ON true
WHERE ey."active" = false
  AND ey."end_date" < (now() AT TIME ZONE 'America/Mexico_City')::date
ON CONFLICT ("year_id") DO NOTHING;
