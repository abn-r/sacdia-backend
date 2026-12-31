-- Manual Member of the month evaluation belongs to the section director and
-- deputy director (product decision 2026-12-15).
--
-- POST /clubs/:clubId/sections/:sectionId/member-of-month/evaluate requires
-- mom:evaluate and, in the service, an active director or deputy-director
-- assignment on the section. The seed also granted mom:evaluate to counselor,
-- secretary, treasurer, secretary-treasurer and assistant-lf, and
-- director-lf / director-union / assistant-union / director-dia /
-- assistant-dia copy every assistant-lf grant. None of them could pass the
-- service check, so the grants only made the permission matrix lie.
--
-- admin, assistant-admin and super-admin keep it: they hold every
-- non-destructive permission by design, and the service still asks for a
-- director assignment.
--
-- Data only. Idempotent: deleting rows that are already gone is a no-op.

DELETE FROM role_permissions rp
USING roles r, permissions p
WHERE rp.role_id = r.role_id
  AND rp.permission_id = p.permission_id
  AND p.permission_name = 'mom:evaluate'
  AND (
    (r.role_category = 'CLUB'
      AND r.role_name IN ('counselor', 'secretary', 'treasurer', 'secretary-treasurer'))
    OR (r.role_category = 'GLOBAL'
      AND r.role_name IN ('assistant-lf', 'director-lf', 'director-union', 'assistant-union', 'director-dia', 'assistant-dia'))
  );
