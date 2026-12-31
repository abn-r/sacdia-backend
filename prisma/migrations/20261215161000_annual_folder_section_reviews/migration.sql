-- Annual evidence folders V1: per-section review history, and the new points
-- rule for folder totals.
--
-- 1. annual_folder_section_reviews: one row per event of a section of a folder
--    (submitted, validated, rejected, confirmed, reopened) with who, at which
--    level (club, local_field, union), the points and the reason.
-- 2. The history is filled from what already exists, so it does not start
--    empty:
--      annual_folder_section_submissions        -> submitted / club
--      lf_approved_by / lf_approved_at          -> validated / local_field
--      union_approved_* + union_decision        -> confirmed or rejected / union
--    The union columns mirror the local field actor when the folder does not
--    require union confirmation (shortcut path: same actor and same instant);
--    those rows are skipped, they are not a union event.
-- 3. Folder totals follow the new rule: a section counts from the moment the
--    local field validates it (VALIDATED or PREAPPROVED_LF), and a section the
--    year end moved from PREAPPROVED_LF to CLOSED_YEAR keeps its points
--    (CLOSED_YEAR with lf_approved_at set).
--
-- Idempotent: CREATE ... IF NOT EXISTS, each backfill insert skips events that
-- are already there, and the totals update only touches rows that differ.

CREATE TABLE IF NOT EXISTS "annual_folder_section_reviews" (
  "review_id"        UUID         NOT NULL DEFAULT gen_random_uuid(),
  "annual_folder_id" UUID         NOT NULL,
  "section_id"       UUID         NOT NULL,
  "event"            VARCHAR(20)  NOT NULL,
  "level"            VARCHAR(20)  NOT NULL,
  "actor_user_id"    UUID,
  "earned_points"    INTEGER,
  "reason"           VARCHAR(500),
  "created_at"       TIMESTAMPTZ(6) NOT NULL DEFAULT now(),

  CONSTRAINT "annual_folder_section_reviews_pkey" PRIMARY KEY ("review_id"),
  CONSTRAINT "annual_folder_section_reviews_event_check"
    CHECK ("event" IN ('submitted', 'validated', 'rejected', 'confirmed', 'reopened')),
  CONSTRAINT "annual_folder_section_reviews_level_check"
    CHECK ("level" IN ('club', 'local_field', 'union'))
);

CREATE INDEX IF NOT EXISTS "idx_annual_folder_section_reviews_folder_section"
  ON "annual_folder_section_reviews" ("annual_folder_id", "section_id", "created_at");

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'annual_folder_section_reviews_annual_folder_id_fkey'
  ) THEN
    ALTER TABLE "annual_folder_section_reviews"
      ADD CONSTRAINT "annual_folder_section_reviews_annual_folder_id_fkey"
      FOREIGN KEY ("annual_folder_id") REFERENCES "annual_folders"("annual_folder_id")
      ON DELETE CASCADE ON UPDATE NO ACTION;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'annual_folder_section_reviews_section_id_fkey'
  ) THEN
    ALTER TABLE "annual_folder_section_reviews"
      ADD CONSTRAINT "annual_folder_section_reviews_section_id_fkey"
      FOREIGN KEY ("section_id") REFERENCES "folder_template_sections"("section_id")
      ON DELETE NO ACTION ON UPDATE NO ACTION;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'annual_folder_section_reviews_actor_user_id_fkey'
  ) THEN
    ALTER TABLE "annual_folder_section_reviews"
      ADD CONSTRAINT "annual_folder_section_reviews_actor_user_id_fkey"
      FOREIGN KEY ("actor_user_id") REFERENCES "users"("user_id")
      ON DELETE NO ACTION ON UPDATE NO ACTION;
  END IF;
END $$;

-- Backfill: submitted / club
INSERT INTO annual_folder_section_reviews
  (annual_folder_id, section_id, event, level, actor_user_id, created_at)
SELECT s.annual_folder_id, s.section_id, 'submitted', 'club', s.submitted_by, s.submitted_at
FROM annual_folder_section_submissions s
WHERE NOT EXISTS (
  SELECT 1 FROM annual_folder_section_reviews r
  WHERE r.annual_folder_id = s.annual_folder_id
    AND r.section_id = s.section_id
    AND r.event = 'submitted'
    AND r.created_at = s.submitted_at
);

-- Backfill: validated / local_field (the points of a section the union later
-- rejected were zeroed, so they are not known any more: NULL)
INSERT INTO annual_folder_section_reviews
  (annual_folder_id, section_id, event, level, actor_user_id, earned_points, created_at)
SELECT e.annual_folder_id, e.section_id, 'validated', 'local_field', e.lf_approved_by,
       CASE WHEN e.union_decision = 'REJECTED_OVERRIDE' THEN NULL ELSE e.earned_points END,
       e.lf_approved_at
FROM annual_folder_section_evaluations e
WHERE e.lf_approved_at IS NOT NULL
  AND NOT EXISTS (
    SELECT 1 FROM annual_folder_section_reviews r
    WHERE r.annual_folder_id = e.annual_folder_id
      AND r.section_id = e.section_id
      AND r.event = 'validated'
      AND r.created_at = e.lf_approved_at
  );

-- Backfill: confirmed / union and rejected / union
INSERT INTO annual_folder_section_reviews
  (annual_folder_id, section_id, event, level, actor_user_id, earned_points, reason, created_at)
SELECT e.annual_folder_id, e.section_id,
       CASE WHEN e.union_decision = 'APPROVED' THEN 'confirmed' ELSE 'rejected' END,
       'union',
       e.union_approved_by,
       CASE WHEN e.union_decision = 'APPROVED' THEN e.earned_points ELSE 0 END,
       CASE WHEN e.union_decision = 'APPROVED' THEN NULL ELSE LEFT(e.notes, 500) END,
       e.union_approved_at
FROM annual_folder_section_evaluations e
WHERE e.union_approved_at IS NOT NULL
  AND e.union_decision IS NOT NULL
  AND NOT (
    e.union_approved_by IS NOT DISTINCT FROM e.lf_approved_by
    AND e.union_approved_at = e.lf_approved_at
  )
  AND NOT EXISTS (
    SELECT 1 FROM annual_folder_section_reviews r
    WHERE r.annual_folder_id = e.annual_folder_id
      AND r.section_id = e.section_id
      AND r.level = 'union'
      AND r.created_at = e.union_approved_at
  );

-- Totals with the new rule, only for folders that have rows the old rule
-- left out (PREAPPROVED_LF, or CLOSED_YEAR that kept the field's validation).
UPDATE annual_folders f
SET total_earned_points = s.points,
    progress_percentage = CASE
      WHEN f.total_max_points > 0 THEN (s.points::double precision / f.total_max_points) * 100
      ELSE 0
    END
FROM (
  SELECT e.annual_folder_id, COALESCE(SUM(e.earned_points), 0)::int AS points
  FROM annual_folder_section_evaluations e
  WHERE e.status IN ('VALIDATED', 'PREAPPROVED_LF')
     OR (e.status = 'CLOSED_YEAR' AND e.lf_approved_at IS NOT NULL)
  GROUP BY e.annual_folder_id
) s
WHERE f.annual_folder_id = s.annual_folder_id
  AND f.annual_folder_id IN (
    SELECT e2.annual_folder_id
    FROM annual_folder_section_evaluations e2
    WHERE e2.status = 'PREAPPROVED_LF'
       OR (e2.status = 'CLOSED_YEAR' AND e2.lf_approved_at IS NOT NULL)
  )
  AND f.total_earned_points IS DISTINCT FROM s.points;
