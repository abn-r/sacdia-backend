-- Local camporees are created, edited and deactivated by the local field
-- (decision 2026-12-03): field, union and division roles and platform admins.
-- Club staff keep reading camporees and registering their club and members,
-- but no longer hold camporees:create, camporees:update or camporees:delete.
--
-- With those grants the territory check let a club's secretary, treasurer,
-- secretary-treasurer, deputy director or director create and edit (and the
-- director deactivate) any local camporee of their local field, because the
-- camporee scope falls back to the local field of the active club assignment.
-- The seed club blocks drop the three keys; this migration removes the rows on
-- existing databases.
--
-- Idempotent: deleting rows already gone is a no-op.

DELETE FROM role_permissions rp
USING roles r, permissions p
WHERE rp.role_id = r.role_id
  AND rp.permission_id = p.permission_id
  AND r.role_category = 'CLUB'
  AND p.permission_name IN ('camporees:create', 'camporees:update', 'camporees:delete');
