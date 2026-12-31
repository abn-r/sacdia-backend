-- Fix the criteria of the seeded achievement "Miembro del Mes" (MILESTONE).
--
-- The old criteria required payload.awarded = true, but the emitter
-- (member-of-month.service.ts) sends { section_id, month, year, total_points }
-- with no `awarded` field, so the milestone could never match. The MILESTONE
-- handler now accepts criteria without field/target (the event occurring at all
-- completes it), which is the shape set here.
--
-- Idempotent: only rewrites the row while it still holds the exact old JSON, so
-- admin edits made through the panel are never overwritten and re-runs are no-ops.

UPDATE "achievements"
SET "criteria" = '{"event":"member_of_month.awarded","operator":"eq"}'::jsonb
WHERE "name" = 'Miembro del Mes'
  AND "type" = 'MILESTONE'
  AND "criteria" = '{"event":"member_of_month.awarded","field":"awarded","operator":"eq","target":true}'::jsonb;
