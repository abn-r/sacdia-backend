-- The pastor reads and downloads monthly reports but never drafts, submits or
-- regenerates them. 20261025120000 and 20261026120000 gave reports:submit and
-- reports:write to every role holding reports:read, the pastor included, but
-- every monthly report mutation needs a club scope the pastor does not hold:
-- those grants only ever answered 403 GUARD_CLUB_SCOPE_REQUIRED.
--
-- The seed pastor block drops both; this migration removes the rows on
-- existing databases.
--
-- Idempotent: deleting rows already gone is a no-op.

DELETE FROM role_permissions rp
USING roles r, permissions p
WHERE rp.role_id = r.role_id
  AND rp.permission_id = p.permission_id
  AND r.role_name = 'pastor'
  AND r.role_category = 'GLOBAL'
  AND p.permission_name IN ('reports:submit', 'reports:write');
