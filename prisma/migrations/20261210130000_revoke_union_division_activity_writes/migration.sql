-- Union and division leadership are read-only on club activities
-- (product decision 2026-12-10, activities panel).
--
-- director-union / assistant-union / director-dia / assistant-dia copy every
-- assistant-lf grant in prisma/seeds/role-permissions.seed.sql, which gave
-- them activities:create, activities:update and activities:delete. Local
-- field keeps them; union and division lose them.
--
-- attendance:manage and attendance:read are KEPT: attendance:manage also
-- gates the union camporee write routes (camporees.controller.ts) and
-- POST /qr/scan. Roll-taking on club activities is closed in the API instead:
-- an actor who reaches the activity through territory must also hold
-- activities:update (POST activities/:id/attendance and
-- GET activities/:id/attendance-roster, `territoryAlsoRequires`).
--
-- admin keeps activities:delete: the "Admin deletes held by territorial
-- roles" grant reads local field, which still holds it.
--
-- Data only. Idempotent: deleting rows that are already gone is a no-op.

DELETE FROM role_permissions rp
USING roles r, permissions p
WHERE rp.role_id = r.role_id
  AND rp.permission_id = p.permission_id
  AND r.role_name IN ('director-union', 'assistant-union', 'director-dia', 'assistant-dia')
  AND r.role_category = 'GLOBAL'
  AND p.permission_name IN ('activities:create', 'activities:update', 'activities:delete');
